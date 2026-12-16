package main

import (
	"bufio"
	"bytes"
	"encoding/csv"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
)

// A compact in-memory timetable, built once at startup and read-only after.
//
// RAPTOR scans patterns and their trips on every round, so everything the inner
// loop touches is an integer index into a slice rather than a map lookup on a
// string. The feed's 989 platform ids become indices at parse time for the same
// reason: string hashing in the round loop would dominate the work the round
// actually does.
type Timetable struct {
	// Stop ids, index-addressable. StopIndex maps the other way.
	Stops     []string
	StopIndex map[string]int

	// One entry per distinct stop sequence. 218 of them across 20,621 trips,
	// which is the number that makes RAPTOR cheap: it scans patterns per round,
	// not trips.
	Patterns []Pattern

	// Footpaths between platforms, indexed by origin stop. Expanded from
	// transfers.txt, which is written in parent stations.
	Transfers [][]Transfer

	// For each stop, the patterns that serve it and where in each pattern it
	// sits. RAPTOR's round loop starts from "which patterns touch a stop I
	// improved last round", so without this index every round would scan all
	// 218 patterns looking for one.
	StopPatterns [][]PatternStop

	// Which service ids run on which dates.
	Services map[string]Service

	// The earliest start_date across Services. MTA publishes the next schedule
	// before it begins, so a feed loaded in between starts after today; see
	// serviceRuns.
	FirstServiceDate string
}

// A group of trips sharing the same ordered stop sequence.
type Pattern struct {
	RouteID string
	Stops   []int  // indices into Timetable.Stops
	Trips   []Trip // sorted by departure from the first stop, then trip id

	// Trips split by service id, for earliestTrip. Weekday and weekend trips
	// share patterns and do overtake each other, so departures at a later stop
	// are only in order within one service (#199).
	ByService []ServiceTrips
}

// The trips of one pattern that belong to one service id.
type ServiceTrips struct {
	ServiceID string
	Trips     []int // indices into Pattern.Trips, in departure order at every stop
}

// One vehicle running a pattern. Arrivals and Departures are parallel to the
// pattern's Stops, in seconds from the start of the service day.
type Trip struct {
	TripID     string
	ServiceID  string
	Arrivals   []int32
	Departures []int32
}

// A pattern passing through a stop, and the stop's position along it.
type PatternStop struct {
	Pattern int // index into Timetable.Patterns
	Index   int // position within that pattern's Stops
}

// A walk between two platforms, in seconds.
type Transfer struct {
	To      int
	Seconds int
}

// Which days a service id runs.
type Service struct {
	Days    [7]bool // Sunday..Saturday, matching time.Weekday
	Start   string  // YYYYMMDD
	End     string
	Added   map[string]bool // exception_type 1
	Removed map[string]bool // exception_type 2
}

// parseGTFSTime converts a GTFS HH:MM:SS into seconds from the start of the
// service day.
//
// The hour field is deliberately not bounded at 24. The feed's latest arrival is
// 28:02:00 and 18,876 rows sit at or past midnight — a train that departs
// Tuesday at 01:30 belongs to Monday's service day and is written 25:30:00.
// Parsing these as clock times does not error; it silently drops the entire
// late-night network, which is the worst kind of bug this data can produce.
func parseGTFSTime(s string) (int32, error) {
	s = strings.TrimSpace(s)
	parts := strings.Split(s, ":")
	if len(parts) != 3 {
		return 0, fmt.Errorf("malformed time %q", s)
	}
	h, err := strconv.Atoi(parts[0])
	if err != nil {
		return 0, fmt.Errorf("malformed hour in %q", s)
	}
	m, err := strconv.Atoi(parts[1])
	if err != nil || m < 0 || m > 59 {
		return 0, fmt.Errorf("malformed minute in %q", s)
	}
	sec, err := strconv.Atoi(parts[2])
	if err != nil || sec < 0 || sec > 59 {
		return 0, fmt.Errorf("malformed second in %q", s)
	}
	if h < 0 {
		return 0, fmt.Errorf("negative hour in %q", s)
	}
	return int32(h*3600 + m*60 + sec), nil
}

// The MTA feed writes a UTF-8 byte order mark before the first header field, so
// a naive lookup of "trip_id" misses on every file.
const bomPrefix = "\xef\xbb\xbf"

// columns reads a CSV header into a name -> index map, tolerating that BOM.
func columns(header []string) map[string]int {
	out := make(map[string]int, len(header))
	for i, name := range header {
		out[strings.TrimPrefix(strings.TrimSpace(name), bomPrefix)] = i
	}
	return out
}

func newReader(b []byte) *csv.Reader {
	r := csv.NewReader(bytes.NewReader(b))
	r.ReuseRecord = true // 565,093 rows; one allocation per row is 565,093 too many
	r.FieldsPerRecord = -1
	return r
}

type stopTimeRow struct {
	stopID    string
	seq       int
	arrival   int32
	departure int32
}

// parseStopTimes reads stop_times.txt into per-trip stop sequences.
//
// It reads a stream so the 36 MB file never sits in memory whole (#130). With
// ReuseRecord every field of a row shares one string, so keeping a field as it
// is would pin the whole line: stop ids and trip ids are copied once and
// interned instead.
func parseStopTimes(src io.Reader) (map[string][]stopTimeRow, error) {
	r := csv.NewReader(bufio.NewReaderSize(src, 1<<16))
	r.ReuseRecord = true
	r.FieldsPerRecord = -1
	head, err := r.Read()
	if err != nil {
		return nil, fmt.Errorf("stop_times header: %w", err)
	}
	c := columns(head)
	for _, need := range []string{"trip_id", "stop_id", "stop_sequence", "arrival_time", "departure_time"} {
		if _, ok := c[need]; !ok {
			return nil, fmt.Errorf("stop_times missing column %q", need)
		}
	}
	ti, si, qi, ai, di := c["trip_id"], c["stop_id"], c["stop_sequence"], c["arrival_time"], c["departure_time"]
	width := max(ti, si, qi, ai, di) + 1

	stopIDs := map[string]string{}
	tripIDs := make(map[string]string, 21000)
	byTrip := make(map[string][]stopTimeRow, 21000)
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("stop_times row: %w", err)
		}
		if len(rec) < width {
			line, _ := r.FieldPos(0)
			return nil, fmt.Errorf("stop_times line %d has %d fields, want at least %d", line, len(rec), width)
		}
		seq, err := strconv.Atoi(strings.TrimSpace(rec[qi]))
		if err != nil {
			return nil, fmt.Errorf("stop_times stop_sequence: %w", err)
		}
		arr, err := parseGTFSTime(rec[ai])
		if err != nil {
			return nil, fmt.Errorf("stop_times arrival_time: %w", err)
		}
		dep, err := parseGTFSTime(rec[di])
		if err != nil {
			return nil, fmt.Errorf("stop_times departure_time: %w", err)
		}
		tripID := intern(tripIDs, rec[ti])
		byTrip[tripID] = append(byTrip[tripID], stopTimeRow{
			stopID: intern(stopIDs, rec[si]), seq: seq, arrival: arr, departure: dep,
		})
	}

	for _, rows := range byTrip {
		sort.Slice(rows, func(i, j int) bool { return rows[i].seq < rows[j].seq })
	}
	return byTrip, nil
}

// intern returns the copy of s held in seen, making one on first sight, so
// every row of a trip or stop shares one small string instead of its line.
// Map keys go through it too: assigning to an existing string key replaces the
// stored key with the new one.
func intern(seen map[string]string, s string) string {
	if v, ok := seen[s]; ok {
		return v
	}
	v := strings.Clone(s)
	seen[v] = v
	return v
}

// parseTrips reads trips.txt into trip id -> (route id, service id).
func parseTrips(raw []byte) (map[string][2]string, error) {
	r := newReader(raw)
	head, err := r.Read()
	if err != nil {
		return nil, fmt.Errorf("trips header: %w", err)
	}
	c := columns(head)
	for _, need := range []string{"trip_id", "route_id", "service_id"} {
		if _, ok := c[need]; !ok {
			return nil, fmt.Errorf("trips missing column %q", need)
		}
	}

	out := make(map[string][2]string, 21000)
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("trips row: %w", err)
		}
		out[rec[c["trip_id"]]] = [2]string{rec[c["route_id"]], rec[c["service_id"]]}
	}
	return out, nil
}

// buildPatterns groups trips by their ordered stop sequence.
//
// 20,621 trips collapse to 218 patterns, and that ratio is what makes RAPTOR
// cheap: a round scans patterns, not trips, and only descends into a pattern's
// trips to find the earliest catchable one.
//
// Trips within a pattern are sorted by departure from the first stop so that
// search can stop at the first catchable trip rather than scanning all of them.
func buildPatterns(byTrip map[string][]stopTimeRow, tripMeta map[string][2]string) ([]Pattern, []string, map[string]int) {
	stopIndex := map[string]int{}
	var stops []string
	indexOf := func(id string) int {
		if i, ok := stopIndex[id]; ok {
			return i
		}
		stopIndex[id] = len(stops)
		stops = append(stops, id)
		return len(stops) - 1
	}

	type key struct {
		route string
		seq   string
	}
	grouped := map[key]*Pattern{}

	for tripID, rows := range byTrip {
		if len(rows) < 2 {
			continue // a single-stop trip cannot carry anyone anywhere
		}
		meta := tripMeta[tripID]
		routeID, serviceID := meta[0], meta[1]

		idxs := make([]int, len(rows))
		parts := make([]string, len(rows))
		arr := make([]int32, len(rows))
		dep := make([]int32, len(rows))
		for i, row := range rows {
			idxs[i] = indexOf(row.stopID)
			parts[i] = row.stopID
			arr[i] = row.arrival
			dep[i] = row.departure
		}

		k := key{route: routeID, seq: strings.Join(parts, ">")}
		p := grouped[k]
		if p == nil {
			p = &Pattern{RouteID: routeID, Stops: idxs}
			grouped[k] = p
		}
		p.Trips = append(p.Trips, Trip{
			TripID: tripID, ServiceID: serviceID, Arrivals: arr, Departures: dep,
		})
	}

	patterns := make([]Pattern, 0, len(grouped))
	for _, p := range grouped {
		sort.Slice(p.Trips, func(i, j int) bool {
			a, b := &p.Trips[i], &p.Trips[j]
			if a.Departures[0] != b.Departures[0] {
				return a.Departures[0] < b.Departures[0]
			}
			return a.TripID < b.TripID
		})
		p.ByService = groupByService(p.Trips)
		patterns = append(patterns, *p)
	}
	// Deterministic order, so two loads of the same feed produce the same
	// timetable and a test can assert on indices.
	sort.Slice(patterns, func(i, j int) bool {
		if patterns[i].RouteID != patterns[j].RouteID {
			return patterns[i].RouteID < patterns[j].RouteID
		}
		if len(patterns[i].Stops) != len(patterns[j].Stops) {
			return len(patterns[i].Stops) > len(patterns[j].Stops)
		}
		return patterns[i].Trips[0].TripID < patterns[j].Trips[0].TripID
	})
	return patterns, stops, stopIndex
}

// groupByService splits a pattern's trips by service id, for earliestTrip's
// binary search (#199).
//
// Each group is ordered by its departures compared stop by stop, so two trips
// leaving the first stop at the same second still sort the way they run
// further on. TestFeedTripsDoNotOvertakeWithinAService checks that this order
// holds at every stop.
func groupByService(trips []Trip) []ServiceTrips {
	at := map[string]int{}
	var groups []ServiceTrips
	for i := range trips {
		id := trips[i].ServiceID
		g, ok := at[id]
		if !ok {
			g = len(groups)
			at[id] = g
			groups = append(groups, ServiceTrips{ServiceID: id})
		}
		groups[g].Trips = append(groups[g].Trips, i)
	}
	for _, g := range groups {
		sort.SliceStable(g.Trips, func(a, b int) bool {
			da, db := trips[g.Trips[a]].Departures, trips[g.Trips[b]].Departures
			for s := range da {
				if da[s] != db[s] {
					return da[s] < db[s]
				}
			}
			return false
		})
	}
	sort.Slice(groups, func(a, b int) bool { return groups[a].ServiceID < groups[b].ServiceID })
	return groups
}

// parseTransfers expands transfers.txt into platform-to-platform footpaths.
//
// The two files disagree on granularity and nothing warns you about it:
// stop_times names platforms (101N, 101S) while transfers names parent stations
// (101). Joining them literally produces a transfer table that matches nothing,
// because no platform id ever appears in transfers.txt. Every station-level rule
// therefore has to be expanded to the platform pairs it actually connects.
//
// 150 of the feed's 613 transfers join *different* stations — 127 to 725 is the
// Times Sq 1/2/3 platforms to the 7 — and those out-of-system walks are what
// make many journeys possible at all.
func parseTransfers(raw []byte, stopIndex map[string]int) ([][]Transfer, error) {
	// Platform ids are the parent id plus a direction suffix, so group the
	// platforms we actually have by their parent.
	platformsOf := map[string][]int{}
	for id, idx := range stopIndex {
		parent := strings.TrimRight(id, "NS")
		platformsOf[parent] = append(platformsOf[parent], idx)
	}

	r := newReader(raw)
	head, err := r.Read()
	if err != nil {
		return nil, fmt.Errorf("transfers header: %w", err)
	}
	c := columns(head)
	for _, need := range []string{"from_stop_id", "to_stop_id"} {
		if _, ok := c[need]; !ok {
			return nil, fmt.Errorf("transfers missing column %q", need)
		}
	}

	out := make([][]Transfer, len(stopIndex))
	seen := map[[2]int]bool{}

	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("transfers row: %w", err)
		}
		from, to := rec[c["from_stop_id"]], rec[c["to_stop_id"]]

		secs := defaultTransferSeconds
		if i, ok := c["min_transfer_time"]; ok && strings.TrimSpace(rec[i]) != "" {
			if v, err := strconv.Atoi(strings.TrimSpace(rec[i])); err == nil {
				secs = v
			}
		}

		for _, a := range platformsOf[from] {
			for _, b := range platformsOf[to] {
				if a == b || seen[[2]int{a, b}] {
					continue
				}
				seen[[2]int{a, b}] = true
				out[a] = append(out[a], Transfer{To: b, Seconds: secs})
			}
		}
	}
	return out, nil
}

// What the feed uses when a transfer carries no min_transfer_time. MTA leaves it
// blank for same-station platform changes, where the walk is short but not free.
const defaultTransferSeconds = 120

// parseCalendar reads calendar.txt and calendar_dates.txt.
//
// Genuinely simple here: the feed carries 7 service ids (Weekday, Saturday,
// Sunday and holiday variants) and 6 exception dates.
func parseCalendar(cal, dates []byte) (map[string]Service, error) {
	out := map[string]Service{}

	r := newReader(cal)
	head, err := r.Read()
	if err != nil {
		return nil, fmt.Errorf("calendar header: %w", err)
	}
	c := columns(head)
	dayCols := []string{"sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"}
	for _, need := range append([]string{"service_id", "start_date", "end_date"}, dayCols...) {
		if _, ok := c[need]; !ok {
			return nil, fmt.Errorf("calendar missing column %q", need)
		}
	}

	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("calendar row: %w", err)
		}
		s := Service{
			Start:   strings.TrimSpace(rec[c["start_date"]]),
			End:     strings.TrimSpace(rec[c["end_date"]]),
			Added:   map[string]bool{},
			Removed: map[string]bool{},
		}
		for i, name := range dayCols {
			s.Days[i] = strings.TrimSpace(rec[c[name]]) == "1"
		}
		out[rec[c["service_id"]]] = s
	}

	if len(dates) == 0 {
		return out, nil
	}

	r = newReader(dates)
	head, err = r.Read()
	if err != nil {
		return nil, fmt.Errorf("calendar_dates header: %w", err)
	}
	c = columns(head)
	for _, need := range []string{"service_id", "date", "exception_type"} {
		if _, ok := c[need]; !ok {
			return nil, fmt.Errorf("calendar_dates missing column %q", need)
		}
	}
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("calendar_dates row: %w", err)
		}
		id := rec[c["service_id"]]
		s, ok := out[id]
		if !ok {
			s = Service{Added: map[string]bool{}, Removed: map[string]bool{}}
		}
		date := strings.TrimSpace(rec[c["date"]])
		switch strings.TrimSpace(rec[c["exception_type"]]) {
		case "1":
			s.Added[date] = true
		case "2":
			s.Removed[date] = true
		}
		out[id] = s
	}
	return out, nil
}

// RunsOn reports whether a service id is active on a YYYYMMDD date with the
// given weekday. Exceptions win over the weekly pattern, which is what makes a
// holiday schedule work.
func (s Service) RunsOn(date string, weekday int) bool {
	if s.Removed[date] {
		return false
	}
	if s.Added[date] {
		return true
	}
	if s.Start != "" && date < s.Start {
		return false
	}
	if s.End != "" && date > s.End {
		return false
	}
	return s.Days[weekday]
}

// serviceRuns reports whether a service id runs on a YYYYMMDD date.
//
// It bridges one gap in MTA's feed: the published file carries a single
// schedule, and MTA replaces it days before that schedule begins. Loaded in
// between, nothing would run until the start date and every plan would come
// back empty. Before FirstServiceDate, the services that begin on it run on
// their weekly pattern instead. They describe the next schedule, not today's,
// but they are close, and live departures still override them.
func (t *Timetable) serviceRuns(id, date string, weekday int) bool {
	svc, ok := t.Services[id]
	if !ok {
		return false
	}
	if svc.RunsOn(date, weekday) {
		return true
	}
	bridging := t.FirstServiceDate != "" && date < t.FirstServiceDate && svc.Start == t.FirstServiceDate
	return bridging && !svc.Removed[date] && svc.Days[weekday]
}

// activeServices counts the service ids that run on a date, bridged ones
// included. Zero means every plan that day comes back empty.
func (t *Timetable) activeServices(date string, weekday int) int {
	n := 0
	for id := range t.Services {
		if t.serviceRuns(id, date, weekday) {
			n++
		}
	}
	return n
}

func firstServiceDate(services map[string]Service) string {
	first := ""
	for _, s := range services {
		if s.Start != "" && (first == "" || s.Start < first) {
			first = s.Start
		}
	}
	return first
}

// BuildTimetable assembles the routing structures from the raw GTFS files.
//
// Pure: it takes bytes and returns data, touching no globals and no network, so
// the whole thing is testable without a feed.
func BuildTimetable(stopTimes, trips, transfers, calendar, calendarDates []byte) (*Timetable, error) {
	return BuildTimetableFrom(bytes.NewReader(stopTimes), trips, transfers, calendar, calendarDates)
}

// BuildTimetableFrom is BuildTimetable reading stop_times.txt as a stream. The
// API passes the file straight out of the feed's ZIP, so its 36 MB are never
// held at once (#130).
func BuildTimetableFrom(stopTimes io.Reader, trips, transfers, calendar, calendarDates []byte) (*Timetable, error) {
	byTrip, err := parseStopTimes(stopTimes)
	if err != nil {
		return nil, err
	}
	meta, err := parseTrips(trips)
	if err != nil {
		return nil, err
	}
	patterns, stops, stopIndex := buildPatterns(byTrip, meta)

	tr, err := parseTransfers(transfers, stopIndex)
	if err != nil {
		return nil, err
	}
	svc, err := parseCalendar(calendar, calendarDates)
	if err != nil {
		return nil, err
	}

	tt := &Timetable{
		Stops: stops, StopIndex: stopIndex,
		Patterns: patterns, Transfers: tr, Services: svc,
		FirstServiceDate: firstServiceDate(svc),
	}
	tt.buildStopPatterns()
	return tt, nil
}

// buildStopPatterns inverts Patterns into a stop -> patterns index.
//
// A stop can appear more than once in one pattern (the feed has none today, but
// a loop route would), so every occurrence gets an entry rather than the first.
func (t *Timetable) buildStopPatterns() {
	t.StopPatterns = make([][]PatternStop, len(t.Stops))
	for pi := range t.Patterns {
		for si, stop := range t.Patterns[pi].Stops {
			t.StopPatterns[stop] = append(t.StopPatterns[stop], PatternStop{Pattern: pi, Index: si})
		}
	}
}

// TripCount is the number of trips across every pattern.
func (t *Timetable) TripCount() int {
	n := 0
	for _, p := range t.Patterns {
		n += len(p.Trips)
	}
	return n
}
