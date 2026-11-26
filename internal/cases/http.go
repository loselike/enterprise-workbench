package cases

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// DemoAccess issues no credentials. Each configured token selects one synthetic department.
type DemoAccess struct {
	TeamAToken       string
	TeamASecondToken string
	TeamBToken       string
}

type Identity struct {
	Department string `json:"department"`
	Name       string `json:"name"`
}

var demoTeamA1 = Identity{"team-a", "演示员工 A1"}
var demoTeamA2 = Identity{"team-a", "演示员工 A2"}
var demoTeamB1 = Identity{"team-b", "演示员工 B1"}

func DemoMembers(department string) []Identity {
	switch department {
	case "team-a":
		return []Identity{demoTeamA1, demoTeamA2}
	case "team-b":
		return []Identity{demoTeamB1}
	default:
		return nil
	}
}

func (a DemoAccess) Authenticate(authorization string) (Identity, bool) {
	token, ok := strings.CutPrefix(authorization, "Bearer ")
	if !ok || token == "" {
		return Identity{}, false
	}
	switch {
	case subtle.ConstantTimeCompare([]byte(token), []byte(a.TeamAToken)) == 1:
		return demoTeamA1, true
	case subtle.ConstantTimeCompare([]byte(token), []byte(a.TeamASecondToken)) == 1:
		return demoTeamA2, true
	case subtle.ConstantTimeCompare([]byte(token), []byte(a.TeamBToken)) == 1:
		return demoTeamB1, true
	default:
		return Identity{}, false
	}
}

func NewRouter(db *pgxpool.Pool, access DemoAccess) http.Handler {
	r := chi.NewRouter()
	r.Get("/healthz", func(w http.ResponseWriter, req *http.Request) {
		ctx, cancel := context.WithTimeout(req.Context(), time.Second)
		defer cancel()
		if err := db.Ping(ctx); err != nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unavailable"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	r.Get("/api/cases/{caseID}/trace", func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		identity, ok := access.Authenticate(req.Header.Get("Authorization"))
		if !ok {
			w.Header().Set("WWW-Authenticate", "Bearer")
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "authentication_required"})
			return
		}
		ServeTrace(db, w, req, identity)
	})
	return r
}

// ServeTrace returns the case history for an authenticated identity.
func ServeTrace(db *pgxpool.Pool, w http.ResponseWriter, req *http.Request, identity Identity) {
	ctx, cancel := context.WithTimeout(req.Context(), 2*time.Second)
	defer cancel()
	trace, err := readTrace(ctx, db, chi.URLParam(req, "caseID"), identity.Department)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "case_not_found"})
	case err != nil:
		log.Print("case trace query failed")
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "case_trace_unavailable"})
	default:
		writeJSON(w, http.StatusOK, trace)
	}
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(data); err != nil {
		log.Print("could not write HTTP response")
	}
}
