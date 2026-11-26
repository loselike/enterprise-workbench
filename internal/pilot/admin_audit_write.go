package pilot

import (
	"context"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/cases"
)

func audit(ctx context.Context, db store.DBTX, user cases.Identity, action, target string) error {
	return store.New(db).RecordOperation(ctx, store.RecordOperationParams{
		Department: user.Department, Actor: user.Name, Action: action, Target: target, ClientIp: sourceIP(ctx),
	})
}
