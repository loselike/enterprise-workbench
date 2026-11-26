package main

import (
	"context"
	"errors"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/admin/store"
	"workbench.local/workbench/internal/identity"
)

func registerDisabledRTX(ctx context.Context, db *pgxpool.Pool, path string) error {
	draft, err := readRegistrationDraft(path)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(draft.Accounts))
	for _, candidate := range draft.Accounts {
		if !rtxID.MatchString(candidate.SourceUserID) {
			return errors.New("invalid RTX source ID")
		}
		ids = append(ids, candidate.SourceUserID)
	}
	slices.Sort(ids)
	if len(slices.Compact(slices.Clone(ids))) != len(ids) {
		return errors.New("duplicate RTX source ID")
	}

	created := 0
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		q := store.New(tx)
		unassigned := identity.UnassignedDepartment
		if err := q.SaveOrganizationUnit(ctx, store.SaveOrganizationUnitParams{ID: unassigned, Name: unassigned}); err != nil {
			return err
		}
		for _, id := range ids {
			candidate, err := q.RegistrationForUpdate(ctx, id)
			if err != nil {
				return errors.New("could not find selected RTX registration")
			}
			if candidate.ProvisionedCode.Valid {
				continue
			}
			name := candidate.DisplayName.String
			if name == "" {
				name = candidate.SourceLogin
			}
			department := candidate.ProposedDepartment.String
			if department == "" {
				department = unassigned
			}
			code := "RTX-" + id
			if err := q.CreateDisabledRTXAccount(ctx, store.CreateDisabledRTXAccountParams{
				Code: code, Name: name, Department: department, Job: candidate.JobTitle.String,
			}); err != nil {
				return errors.New("could not create disabled RTX account; check duplicate account code or name")
			}
			if err := q.BindManagedRTXAccount(ctx, store.BindManagedRTXAccountParams{Code: nullableText(code), SourceID: id}); err != nil {
				return err
			}
			if err := recordRegistrationAction(ctx, tx, code, "admin_account_provisioned"); err != nil {
				return err
			}
			created++
		}
		return nil
	})
	if err == nil {
		fmt.Printf("Created %d disabled RTX directory accounts; %d already registered.\n", created, len(ids)-created)
	}
	return err
}
