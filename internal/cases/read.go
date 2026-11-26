package cases

import (
	"context"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Trace struct {
	Case        CaseSummary  `json:"case"`
	Batch       BatchSummary `json:"batch"`
	Assignments []Assignment `json:"assignments"`
}

type CaseSummary struct {
	ID              string  `json:"id"`
	SourceSystem    string  `json:"sourceSystem"`
	SourceCaseID    string  `json:"sourceCaseId"`
	CaseSerial      string  `json:"caseSerial"`
	CurrentAssignee *string `json:"currentAssignee"`
}

type BatchSummary struct {
	ID              string `json:"id"`
	SourceBatchCode string `json:"sourceBatchCode"`
}

type Assignment struct {
	ID               string    `json:"id"`
	SourceTaskID     string    `json:"sourceTaskId"`
	PreviousAssignee *string   `json:"previousAssignee"`
	AssignedAssignee string    `json:"assignedAssignee"`
	AssignedAt       time.Time `json:"assignedAt"`
}

func readTrace(ctx context.Context, db *pgxpool.Pool, caseID, scope string) (Trace, error) {
	const query = `
SELECT c.id, c.source_system, c.source_case_id, c.case_serial, c.current_assignee,
       b.id, b.source_batch_code,
       COALESCE((
           SELECT jsonb_agg(
               jsonb_build_object(
                   'id', h.id,
                   'sourceTaskId', h.source_task_id,
                   'previousAssignee', h.previous_assignee,
                   'assignedAssignee', h.assigned_assignee,
                   'assignedAt', h.assigned_at
               ) ORDER BY h.assigned_at, h.id
           )
           FROM assignment_history AS h
           WHERE h.case_id = c.id
       ), '[]'::jsonb)
FROM collection_case AS c
JOIN import_batch AS b ON b.id = c.batch_id
WHERE c.id = $1 AND c.scope_key = $2`
	var result Trace
	var assignments []byte
	err := db.QueryRow(ctx, query, caseID, scope).Scan(
		&result.Case.ID, &result.Case.SourceSystem, &result.Case.SourceCaseID,
		&result.Case.CaseSerial, &result.Case.CurrentAssignee, &result.Batch.ID,
		&result.Batch.SourceBatchCode, &assignments,
	)
	if err != nil {
		return Trace{}, err
	}
	if err := json.Unmarshal(assignments, &result.Assignments); err != nil {
		return Trace{}, err
	}
	return result, nil
}
