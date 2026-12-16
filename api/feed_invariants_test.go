package main

import (
	"fmt"
	"os"
	"sort"
	"testing"
	"time"
)

// Assertions about MTA's feed rather than about this code.
//
// These exist because the router depends on properties of the data that nothing
// in this repository controls. If a future feed breaks one, RAPTOR keeps
// returning plausible itineraries that are quietly wrong, and every other test
// still passes — the same shape as the two bugs that reached production.
//
// Skipped unless GTFS_DIR points at an extracted feed, so ordinary `go test`
// and the PR pipeline are unaffected. A scheduled workflow runs them weekly
// against a freshly downloaded feed; see .github/workflows/feed-check.yml.

func loadRealTimetable(t *testing.T) *Timetable {
	t.Helper()
	dir := os.Getenv("GTFS_DIR")
	if dir == "" {
		t.Skip("set GTFS_DIR to an extracted GTFS feed to run this")
	}
	read := func(name string) []byte {
		b, err := os.ReadFile(dir + "/" + name)
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		return b
	}
	tt, err := BuildTimetable(read("stop_times.txt"), read("trips.txt"),
		read("transfers.txt"), read("calendar.txt"), read("calendar_dates.txt"))
	if err != nil {
		t.Fatalf("build timetable: %v", err)
	}
	return tt
}

// TestFeedTripsDoNotOvertakeWithinAService is the load-bearing one.
//
// earliestTrip binary-searches a pattern's trips rather than scanning them,
// which is only correct if a trip that departs later never arrives earlier. If
// that stops being true, the search returns a trip that is not the best one,
// every itinerary still looks reasonable, and nothing errors.
//
// Measured when this was written: 0 violations across 20,228 adjacent pairs.
//
// It walks Pattern.ByService, the order earliestTrip's search relies on, so
// trips leaving the first stop at the same second are checked as the search
// sees them.
//
// The comparison has to be *within a service*. Across services the same feed
// shows 3,067 apparent overtakes, because a Saturday trip and a weekday trip
// share a pattern and never run on the same day. That is why earliestTrip
// searches each service's trips separately (#199); until #199 it searched all
// of them at once and boarded trains that had already left.
func TestFeedTripsDoNotOvertakeWithinAService(t *testing.T) {
	tt := loadRealTimetable(t)

	pairs, violations := 0, 0
	var examples []string

	for pi := range tt.Patterns {
		p := &tt.Patterns[pi]
		for _, g := range p.ByService {
			service, idxs := g.ServiceID, g.Trips
			for k := 0; k+1 < len(idxs); k++ {
				earlier, later := &p.Trips[idxs[k]], &p.Trips[idxs[k+1]]
				pairs++
				for s := range earlier.Departures {
					if later.Departures[s] < earlier.Departures[s] {
						violations++
						if len(examples) < 5 {
							examples = append(examples, fmt.Sprintf(
								"route %s service %s stop %d: %s departs %d, %s departs %d",
								p.RouteID, service, s,
								earlier.TripID, earlier.Departures[s],
								later.TripID, later.Departures[s]))
						}
						break
					}
				}
			}
		}
	}

	t.Logf("checked %d adjacent same-service trip pairs across %d patterns", pairs, len(tt.Patterns))
	if pairs == 0 {
		t.Fatal("no pairs checked — the timetable looks empty")
	}
	if violations > 0 {
		t.Errorf("%d trip pairs overtake within a service; earliestTrip's binary search is no longer sound", violations)
		for _, e := range examples {
			t.Errorf("   %s", e)
		}
	}
}

// TestFeedServicesRunningTogetherDoNotOvertake covers what the test above
// leaves out: two services that run on the same day. earliestTrip boards the
// first departure across them, which is only the fastest train if their trips
// don't overtake each other either.
//
// For each of the next 60 days and each pattern, it orders that day's running
// trips stop by stop and checks that no trip leaves or arrives anywhere before
// the one ahead of it. Each set of services is checked once.
func TestFeedServicesRunningTogetherDoNotOvertake(t *testing.T) {
	tt := loadRealTimetable(t)

	seen := map[string]bool{}
	sets, pairs, violations := 0, 0, 0
	var examples []string
	d := time.Now().In(feedLocation())
	for n := 0; n < 60; n, d = n+1, d.AddDate(0, 0, 1) {
		date, weekday := d.Format("20060102"), int(d.Weekday())
		for pi := range tt.Patterns {
			p := &tt.Patterns[pi]
			var services []string
			for _, g := range p.ByService {
				if tt.serviceRuns(g.ServiceID, date, weekday) {
					services = append(services, g.ServiceID)
				}
			}
			key := fmt.Sprint(pi, services)
			if len(services) < 2 || seen[key] {
				continue
			}
			seen[key] = true
			sets++

			var idxs []int
			for _, g := range p.ByService {
				if tt.serviceRuns(g.ServiceID, date, weekday) {
					idxs = append(idxs, g.Trips...)
				}
			}
			sort.SliceStable(idxs, func(a, b int) bool {
				da, db := p.Trips[idxs[a]].Departures, p.Trips[idxs[b]].Departures
				for s := range da {
					if da[s] != db[s] {
						return da[s] < db[s]
					}
				}
				return false
			})
			for k := 0; k+1 < len(idxs); k++ {
				earlier, later := &p.Trips[idxs[k]], &p.Trips[idxs[k+1]]
				pairs++
				for s := range earlier.Departures {
					if later.Departures[s] < earlier.Departures[s] || later.Arrivals[s] < earlier.Arrivals[s] {
						violations++
						if len(examples) < 5 {
							examples = append(examples, fmt.Sprintf(
								"route %s on %s stop %d: %s (%s) arrives %s and leaves %s, then %s (%s) arrives %s and leaves %s",
								p.RouteID, date, s,
								earlier.TripID, earlier.ServiceID, hhmmss(earlier.Arrivals[s]), hhmmss(earlier.Departures[s]),
								later.TripID, later.ServiceID, hhmmss(later.Arrivals[s]), hhmmss(later.Departures[s])))
						}
						break
					}
				}
			}
		}
	}

	t.Logf("checked %d adjacent pairs in %d pattern and service sets running together over 60 days", pairs, sets)
	if violations > 0 {
		t.Errorf("%d trip pairs from services running on the same day overtake; earliestTrip can board a slower train", violations)
		for _, e := range examples {
			t.Errorf("   %s", e)
		}
	}
}

// TestFeedEarliestTripMatchesScan checks every boarding lookup against a full
// scan of the pattern's trips (#199).
//
// For each pattern, stop and running trip on the coming Wednesday, Saturday
// and Sunday, it asks for the next train at that trip's departure and one
// second after it. Those are the moments a lookup can go wrong, so it is
// exhaustive where it matters without trying every second of the day.
func TestFeedEarliestTripMatchesScan(t *testing.T) {
	tt := loadRealTimetable(t)

	var days []serviceDay
	d := time.Now().In(feedLocation())
	for len(days) < 3 {
		if wd := d.Weekday(); wd == time.Wednesday || wd == time.Saturday || wd == time.Sunday {
			days = append(days, serviceDay{date: d.Format("20060102"), weekday: int(wd)})
		}
		d = d.AddDate(0, 0, 1)
	}

	checks, misses := 0, 0
	var examples []string
	miss := func(format string, args ...any) {
		misses++
		if len(examples) < 5 {
			examples = append(examples, fmt.Sprintf(format, args...))
		}
	}
	show := func(s int32) string {
		if s < 0 {
			return "none"
		}
		return hhmmss(s)
	}
	for _, day := range days {
		catchable := 0
		for pi := range tt.Patterns {
			trips := tt.Patterns[pi].Trips
			running := make([]bool, len(trips))
			for i := range trips {
				running[i] = tt.serviceRuns(trips[i].ServiceID, day.date, day.weekday)
			}
			for si := range tt.Patterns[pi].Stops {
				for _, base := range trips {
					for _, after := range []int32{base.Departures[si], base.Departures[si] + 1} {
						checks++
						want := int32(-1)
						for i := range trips {
							if dep := trips[i].Departures[si]; running[i] && dep >= after && (want < 0 || dep < want) {
								want = dep
							}
						}
						if want >= 0 {
							catchable++
						}
						got := int32(-1)
						i := tt.earliestTrip(pi, si, after, day)
						if i >= 0 {
							got = trips[i].Departures[si]
						}
						switch {
						case i >= 0 && !running[i]:
							miss("route %s on %s at stop %d, ready %s: got %s, whose service %s does not run that day",
								tt.Patterns[pi].RouteID, day.date, si, hhmmss(after), trips[i].TripID, trips[i].ServiceID)
						case got != want:
							miss("route %s on %s at stop %d, ready %s: want %s, got %s",
								tt.Patterns[pi].RouteID, day.date, si, hhmmss(after), show(want), show(got))
						}
					}
				}
			}
		}
		// An expired feed runs nothing, and every lookup would pass as none == none.
		if catchable == 0 {
			t.Errorf("no lookup on %s finds a train; the feed may not cover that day", day.date)
		}
	}

	t.Logf("checked %d lookups on %v", checks, days)
	if checks == 0 {
		t.Fatal("no lookups checked — the timetable looks empty")
	}
	if misses > 0 {
		t.Errorf("%d lookups return a different train than a full scan", misses)
		for _, e := range examples {
			t.Errorf("   %s", e)
		}
	}
}

// TestFeedShapeHasNotCollapsed catches a feed that parses but has lost most of
// itself — a truncated upload, a changed id scheme, a dropped file.
func TestFeedShapeHasNotCollapsed(t *testing.T) {
	tt := loadRealTimetable(t)

	footpaths := 0
	for _, list := range tt.Transfers {
		footpaths += len(list)
	}
	t.Logf("patterns=%d trips=%d platforms=%d services=%d footpaths=%d",
		len(tt.Patterns), tt.TripCount(), len(tt.Stops), len(tt.Services), footpaths)

	// Ranges, not exact values: the feed legitimately changes week to week.
	// Recorded when written: 218 / 20,621 / 989 / 7 / 1,522.
	for _, c := range []struct {
		name     string
		got      int
		min, max int
	}{
		{"patterns", len(tt.Patterns), 150, 400},
		{"trips", tt.TripCount(), 15000, 30000},
		{"platforms", len(tt.Stops), 900, 1100},
		{"services", len(tt.Services), 3, 20},
		{"footpaths", footpaths, 800, 3000},
	} {
		if c.got < c.min || c.got > c.max {
			t.Errorf("%s = %d, outside the expected %d..%d — the feed's shape changed",
				c.name, c.got, c.min, c.max)
		}
	}
}

// TestFeedStillRunsPastMidnight guards the late-night network.
//
// GTFS writes a 1:30am train as 25:30, and 18,876 rows sit at or past 24:00. If
// they disappear, either MTA changed how it expresses them or the parser started
// dropping them — and overnight trips would vanish without any error.
func TestFeedStillRunsPastMidnight(t *testing.T) {
	tt := loadRealTimetable(t)

	past, latest := 0, int32(0)
	for pi := range tt.Patterns {
		for ti := range tt.Patterns[pi].Trips {
			for _, sec := range tt.Patterns[pi].Trips[ti].Arrivals {
				if sec >= serviceDaySeconds {
					past++
				}
				if sec > latest {
					latest = sec
				}
			}
		}
	}
	t.Logf("stop times at or past 24:00: %d, latest %s", past, formatServiceTime(latest))

	if past < 5000 {
		t.Errorf("only %d stop times past midnight; the late-night network may have been dropped", past)
	}
	if latest < serviceDaySeconds {
		t.Error("no stop time reaches 24:00 at all")
	}
}

func formatServiceTime(secs int32) string {
	return fmt.Sprintf("%02d:%02d:%02d", secs/3600, (secs%3600)/60, secs%60)
}

// TestFeedStillRoutesReferenceJourneys checks the whole pipeline end to end on
// journeys a New Yorker can sanity-check.
func TestFeedStillRoutesReferenceJourneys(t *testing.T) {
	tt := loadRealTimetable(t)

	// A Wednesday at 09:00, in the feed's zone, so results do not depend on when
	// the job happens to run.
	depart := time.Date(2026, 9, 9, 9, 0, 0, 0, feedLocation())

	cases := []struct {
		name         string
		from, to     string
		maxMinutes   int32
		maxTransfers int
	}{
		{"Times Sq to Grand Central", "127", "631", 25, 2},
		{"96 St to Union Sq", "120", "635", 45, 2},
		{"Bedford Av to Times Sq", "L08", "127", 45, 2},
		{"Inwood-207 to Far Rockaway", "A02", "H11", 160, 2},
		{"Coney Island to Times Sq", "D43", "127", 100, 2},
	}

	for _, c := range cases {
		from := platformsForAll(tt, c.from)
		to := platformsForAll(tt, c.to)
		if len(from) == 0 || len(to) == 0 {
			t.Errorf("%s: station id no longer resolves (%s -> %s)", c.name, c.from, c.to)
			continue
		}

		journeys := tt.Plan(PlanRequest{From: from, To: to, DepartAt: depart})
		if len(journeys) == 0 {
			t.Errorf("%s: no journey found", c.name)
			continue
		}

		best := journeys[len(journeys)-1]
		mins := (best.ArriveSecs - best.DepartSecs) / 60
		t.Logf("%-30s %3d min, %d transfers", c.name, mins, best.Transfers)

		if mins <= 0 || mins > c.maxMinutes {
			t.Errorf("%s: %d minutes is outside the plausible range (max %d)", c.name, mins, c.maxMinutes)
		}
		if best.Transfers > c.maxTransfers {
			t.Errorf("%s: %d transfers, expected at most %d", c.name, best.Transfers, c.maxTransfers)
		}
	}
}
