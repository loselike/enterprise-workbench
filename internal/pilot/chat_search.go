package pilot

import (
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/pilot/chatstore"
)

type conversationMatch struct {
	ID        int64     `json:"id"`
	Thread    string    `json:"thread"`
	Title     string    `json:"title"`
	Sender    string    `json:"sender"`
	Snippet   string    `json:"snippet"`
	CreatedAt time.Time `json:"createdAt"`
}

func (s service) searchConversations(w http.ResponseWriter, req *http.Request, user cases.Identity) {
	search, ok := recentSearch(w, req)
	if !ok {
		return
	}
	limit, ok := recentLimit(w, req)
	if !ok {
		return
	}
	results := []conversationMatch{}
	if search == "" {
		reply(w, http.StatusOK, results)
		return
	}
	ctx := req.Context()
	err := pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		policies, err := loadPolicies(ctx, tx)
		if err != nil {
			return err
		}
		groups, err := groupThreads(ctx, user, "", chatstore.New(tx))
		if err != nil {
			return err
		}
		threads := append(availableThreads(policies, user, false), groups...)
		storage := make([]string, 0, len(threads))
		kinds := make([]string, 0, len(threads))
		cutoffs := make([]int64, 0, len(threads))
		keys := make([]string, 0, len(threads))
		titles := make([]string, 0, len(threads))
		for _, thread := range threads {
			if thread.sqlKey == "system" {
				continue // The department conversation already includes system notifications.
			}
			storage, kinds = append(storage, thread.storage), append(kinds, thread.sqlKey)
			cutoffs = append(cutoffs, thread.visibleAfter)
			keys, titles = append(keys, thread.Key), append(titles, thread.Title)
		}
		rows, err := tx.Query(ctx, `SELECT m.id,t.key,t.title,m.sender,
			COALESCE(NULLIF(substring(m.body FROM greatest(1,strpos(lower(m.body), lower($6)) - 12) FOR 160),''),a.name,'[附件]'),
			m.created_at
			FROM unnest($1::text[],$2::text[],$3::bigint[],$4::text[],$5::text[]) t(scope,kind,cutoff,key,title)
			JOIN pilot_message m ON m.department=t.scope AND m.thread_key=t.kind AND m.id>t.cutoff
			LEFT JOIN pilot_chat_attachment a ON a.message_id=m.id
			WHERE strpos(lower(m.body),lower($6))>0 OR strpos(lower(m.sender),lower($6))>0
			    OR strpos(lower(a.name),lower($6))>0
			ORDER BY m.id DESC LIMIT $7`, storage, kinds, cutoffs, keys, titles, search, limit)
		if err != nil {
			return err
		}
		results, err = pgx.CollectRows(rows, pgx.RowToStructByPos[conversationMatch])
		return err
	})
	if err != nil {
		unavailable(w, "search accessible conversations")
		return
	}
	reply(w, http.StatusOK, results)
}
