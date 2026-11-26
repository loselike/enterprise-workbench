package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/admin/store"
)

type rtxGroupDraft struct {
	SourceGroupID string   `json:"sourceGroupId"`
	Name          string   `json:"name"`
	Members       []string `json:"memberSourceUserIds"`
}

func importRTXGroups(ctx context.Context, db *pgxpool.Pool, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return errors.New("could not open RTX group draft")
	}
	defer f.Close()

	const maxDraft = 2 << 20
	raw, err := io.ReadAll(io.LimitReader(f, maxDraft+1))
	if err != nil || len(raw) > maxDraft {
		return errors.New("could not read RTX group draft")
	}
	var draft struct {
		Format string          `json:"format"`
		Source string          `json:"source"`
		Groups []rtxGroupDraft `json:"groups"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&draft) != nil || decoder.Decode(new(any)) != io.EOF ||
		draft.Format != "workbench-rtx-groups/v1" || draft.Source != "Tencent RTX" || len(draft.Groups) == 0 {
		return errors.New("invalid RTX group draft")
	}

	count := 0
	slices.SortFunc(draft.Groups, func(a, b rtxGroupDraft) int { return strings.Compare(a.SourceGroupID, b.SourceGroupID) })
	for i, group := range draft.Groups {
		if !rtxID.MatchString(group.SourceGroupID) || !validPersonText(group.Name, 60) || len(group.Members) == 0 ||
			(i > 0 && draft.Groups[i-1].SourceGroupID == group.SourceGroupID) {
			return errors.New("invalid or duplicate RTX group")
		}
		slices.Sort(group.Members)
		for i, member := range group.Members {
			if !rtxID.MatchString(member) || (i > 0 && group.Members[i-1] == member) {
				return errors.New("invalid or duplicate RTX group member")
			}
		}
		count += len(group.Members)
	}

	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		q := store.New(tx)
		for _, group := range draft.Groups {
			id := nullableText(group.SourceGroupID)
			_, err := q.InsertRTXGroup(ctx, store.InsertRTXGroupParams{RtxSourceID: id, Title: group.Name})
			if errors.Is(err, pgx.ErrNoRows) {
				existing, err := q.ExistingRTXGroup(ctx, id)
				if err != nil || existing.Title != group.Name || !slices.Equal(existing.Members, group.Members) {
					return errors.New("RTX group differs from the registered roster")
				}
				continue
			}
			if err != nil {
				return errors.New("could not register RTX group")
			}
			if err := q.InsertRTXGroupMembers(ctx, store.InsertRTXGroupMembersParams{
				SourceGroupID: group.SourceGroupID, SourceUserIds: group.Members,
			}); err != nil {
				return errors.New("could not register RTX membership; import the matching personnel draft first")
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	fmt.Printf("Registered %d RTX groups and %d memberships.\n", len(draft.Groups), count)
	return nil
}
