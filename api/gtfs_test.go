package main

import (
	"archive/zip"
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

// buildTestZip creates an in-memory ZIP archive from name→contents pairs.
func buildTestZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, contents := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("create %s in zip: %v", name, err)
		}
		if _, err := w.Write([]byte(contents)); err != nil {
			t.Fatalf("write %s in zip: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

func fullGTFSZip(t *testing.T) []byte {
	return buildTestZip(t, map[string]string{
		"stops.txt":  "stop_id,stop_name\n127,Times Sq-42 St\n",
		"routes.txt": "route_id,route_color\n1,EE352E\n",
		"shapes.txt": "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n",
		"trips.txt":  "route_id,trip_id,shape_id,service_id\n1,t1,s1,Weekday\n",
		// Routing files. Extracted and parsed at startup, then dropped rather
		// than served — see TestRoutingFilesAreNotServed.
		"stop_times.txt":     "trip_id,stop_id,stop_sequence,arrival_time,departure_time\nt1,101N,1,10:00:00,10:00:00\nt1,103N,2,10:03:00,10:03:00\n",
		"transfers.txt":      "from_stop_id,to_stop_id,transfer_type,min_transfer_time\n101,101,2,180\n",
		"calendar.txt":       "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWeekday,1,1,1,1,1,0,0,20260101,20261231\n",
		"calendar_dates.txt": "service_id,date,exception_type\nWeekday,20261225,2\n",
	})
}

func TestOpenGTFSZipSuccess(t *testing.T) {
	files, stopTimes, err := openGTFSZip(fullGTFSZip(t))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	// Every wanted file but stop_times.txt is read; that one stays in the ZIP.
	want := len(servedGTFSFiles) + len(routingGTFSFiles) - 1
	if len(files) != want {
		t.Errorf("expected %d files, got %d", want, len(files))
	}
	if _, ok := files[streamedGTFSFile]; ok {
		t.Errorf("%s should be left in the ZIP, not read", streamedGTFSFile)
	}
	if stopTimes == nil || stopTimes.Name != streamedGTFSFile {
		t.Errorf("expected the unopened %s, got %v", streamedGTFSFile, stopTimes)
	}
	if !bytes.Contains(files["stops.txt"], []byte("Times Sq-42 St")) {
		t.Errorf("stops.txt missing expected content")
	}
}

func TestOpenGTFSZipMissingFile(t *testing.T) {
	zip := buildTestZip(t, map[string]string{
		"stops.txt":  "stop_id\n127\n",
		"routes.txt": "route_id\n1\n",
		"shapes.txt": "shape_id\n",
		// trips.txt intentionally omitted
	})
	_, _, err := openGTFSZip(zip)
	if err == nil {
		t.Fatal("expected error for missing trips.txt, got nil")
	}
}

func TestOpenGTFSZipMissingStopTimes(t *testing.T) {
	// stop_times.txt is checked apart from the files read into memory, so it
	// gets its own case: a feed without it must fail the load.
	files := map[string]string{
		"stops.txt":          "stop_id\n127\n",
		"routes.txt":         "route_id\n1\n",
		"shapes.txt":         "shape_id\n",
		"trips.txt":          "route_id\n1\n",
		"transfers.txt":      "from_stop_id\n127\n",
		"calendar.txt":       "service_id\nWKD\n",
		"calendar_dates.txt": "service_id\nWKD\n",
	}
	_, _, err := openGTFSZip(buildTestZip(t, files))
	if err == nil || !strings.Contains(err.Error(), streamedGTFSFile) {
		t.Fatalf("expected an error naming %s, got %v", streamedGTFSFile, err)
	}
}

func TestOpenGTFSZipIgnoresExtraFiles(t *testing.T) {
	files := map[string]string{
		"stops.txt":          "stop_id\n127\n",
		"routes.txt":         "route_id\n1\n",
		"shapes.txt":         "shape_id\n",
		"trips.txt":          "route_id\n1\n",
		"stop_times.txt":     "trip_id\nA\n",
		"transfers.txt":      "from_stop_id\n127\n",
		"calendar.txt":       "service_id\nWKD\n",
		"calendar_dates.txt": "service_id\nWKD\n",
		// Neither served nor needed for routing.
		"agency.txt":    "agency_id\nMTA\n",
		"feed_info.txt": "feed_publisher_name\nMTA\n",
	}
	out, _, err := openGTFSZip(buildTestZip(t, files))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	for _, name := range []string{"agency.txt", "feed_info.txt"} {
		if _, ok := out[name]; ok {
			t.Errorf("%s should not be extracted", name)
		}
	}
	want := len(servedGTFSFiles) + len(routingGTFSFiles) - 1
	if len(out) != want {
		t.Errorf("expected only %d wanted files, got %d", want, len(out))
	}
}

func TestOpenGTFSZipInvalidArchive(t *testing.T) {
	_, _, err := openGTFSZip([]byte("not a zip file"))
	if err == nil {
		t.Fatal("expected error for invalid zip, got nil")
	}
}

func TestHandleGTFSFileServed(t *testing.T) {
	files, _, err := openGTFSZip(fullGTFSZip(t))
	if err != nil {
		t.Fatalf("setup parse failed: %v", err)
	}
	gtfsMu.Lock()
	gtfsFiles = files
	gtfsMu.Unlock()

	req := httptest.NewRequest(http.MethodGet, "/api/gtfs/stops.txt", nil)
	w := httptest.NewRecorder()
	newMux(&app{}).ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("expected 200, got %d", w.Code)
	}
	if ct := w.Header().Get("Content-Type"); ct != "text/plain; charset=utf-8" {
		t.Errorf("expected text/plain content type, got %q", ct)
	}
	if !bytes.Contains(w.Body.Bytes(), []byte("Times Sq-42 St")) {
		t.Errorf("response body missing expected stops content")
	}
}

func TestHandleGTFSFileNotFound(t *testing.T) {
	files, _, err := openGTFSZip(fullGTFSZip(t))
	if err != nil {
		t.Fatalf("setup parse failed: %v", err)
	}
	gtfsMu.Lock()
	gtfsFiles = files
	gtfsMu.Unlock()

	req := httptest.NewRequest(http.MethodGet, "/api/gtfs/nonexistent.txt", nil)
	w := httptest.NewRecorder()
	newMux(&app{}).ServeHTTP(w, req)

	if w.Code != http.StatusNotFound {
		t.Errorf("expected 404, got %d", w.Code)
	}
}

func TestBuildTimetableFromZipMatchesBytes(t *testing.T) {
	// The API streams stop_times.txt out of the ZIP, while tests and benches
	// pass bytes to BuildTimetable. Both must build the same timetable.
	files, stopTimes, err := openGTFSZip(fullGTFSZip(t))
	if err != nil {
		t.Fatalf("open zip: %v", err)
	}
	rc, err := stopTimes.Open()
	if err != nil {
		t.Fatalf("open stop_times: %v", err)
	}
	streamed, err := BuildTimetableFrom(rc,
		files["trips.txt"], files["transfers.txt"], files["calendar.txt"], files["calendar_dates.txt"])
	rc.Close()
	if err != nil {
		t.Fatalf("build from zip: %v", err)
	}

	rc, err = stopTimes.Open()
	if err != nil {
		t.Fatalf("reopen stop_times: %v", err)
	}
	raw, err := io.ReadAll(rc)
	rc.Close()
	if err != nil {
		t.Fatalf("read stop_times: %v", err)
	}
	whole, err := BuildTimetable(raw,
		files["trips.txt"], files["transfers.txt"], files["calendar.txt"], files["calendar_dates.txt"])
	if err != nil {
		t.Fatalf("build from bytes: %v", err)
	}

	if streamed.TripCount() != 1 {
		t.Errorf("expected 1 trip, got %d", streamed.TripCount())
	}
	if !reflect.DeepEqual(streamed, whole) {
		t.Error("the streamed and in-memory builds differ")
	}
}

func TestLoadGTFSStaticServesOnlyServedFiles(t *testing.T) {
	// The whole startup path: download, stream stop_times.txt into the
	// timetable, and keep only the served files for /gtfs/*.
	zipBytes := fullGTFSZip(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(zipBytes)
	}))
	defer srv.Close()
	t.Setenv("GTFS_STATIC_URL", srv.URL)

	gtfsMu.Lock()
	prevFiles, prevTT := gtfsFiles, timetable
	gtfsMu.Unlock()
	t.Cleanup(func() {
		gtfsMu.Lock()
		gtfsFiles, timetable = prevFiles, prevTT
		gtfsMu.Unlock()
	})

	if err := loadGTFSStatic(); err != nil {
		t.Fatalf("loadGTFSStatic: %v", err)
	}
	gtfsMu.RLock()
	defer gtfsMu.RUnlock()
	if len(gtfsFiles) != len(servedGTFSFiles) {
		t.Errorf("expected %d served files, got %d", len(servedGTFSFiles), len(gtfsFiles))
	}
	for name := range gtfsFiles {
		if !servedGTFSFiles[name] {
			t.Errorf("%s must not be served", name)
		}
	}
	if timetable == nil || timetable.TripCount() != 1 {
		t.Errorf("expected a timetable with 1 trip, got %+v", timetable)
	}
}
