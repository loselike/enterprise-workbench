package pilot

import (
	"net/http"

	"github.com/jackc/pgx/v5"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

type rtxReviewPerson struct {
	ID          string `json:"id"`
	Login       string `json:"login"`
	DisplayName string `json:"displayName"`
	Department  string `json:"department"`
	JobTitle    string `json:"jobTitle"`
	Pending     bool   `json:"pending"`
}

type rtxReviewGroup struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	Members []string `json:"members"`
}

func (s service) canReviewRTX(account store.AccountAccessRow) bool {
	return s.formal != nil && account.AccountEnabled && account.SystemAdmin &&
		s.rtxReviewerCode != "" && s.rtxReviewerCode == account.Code
}

func (s service) listRTXReview(w http.ResponseWriter, req *http.Request, _ cases.Identity) {
	ctx := req.Context()
	if !s.canReviewRTX(accountAccess(ctx)) {
		failure(w, http.StatusForbidden, "需要人员导入核对权限")
		return
	}

	var result struct {
		People []rtxReviewPerson `json:"people"`
		Groups []rtxReviewGroup  `json:"groups"`
	}
	err := pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		q := store.New(tx)
		people, err := q.ReadRTXReviewPeople(ctx)
		if err != nil {
			return err
		}
		groups, err := q.ReadRTXReviewGroups(ctx)
		if err != nil {
			return err
		}
		result.People = make([]rtxReviewPerson, 0, len(people))
		for _, p := range people {
			result.People = append(result.People, rtxReviewPerson{
				ID: p.SourceID, Login: p.SourceLogin, DisplayName: p.DisplayName,
				Department: p.Department, JobTitle: p.JobTitle, Pending: p.Pending,
			})
		}
		result.Groups = make([]rtxReviewGroup, 0, len(groups))
		for _, g := range groups {
			result.Groups = append(result.Groups, rtxReviewGroup{ID: g.RtxSourceID.String, Title: g.Title, Members: g.Members})
		}
		return nil
	})
	if err != nil {
		unavailable(w, "read RTX roster")
		return
	}
	reply(w, http.StatusOK, result)
}
