#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
    echo "usage: $0 /absolute/output/release.tar.gz" >&2
    exit 2
fi

output=$1
root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
cd "$root"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
(cd web && npm ci && npm run build)
mkdir -p "$stage/init"
env CGO_ENABLED=0 GOOS=linux GOARCH="${WB_BUILD_ARCH:-amd64}" go build -trimpath -o "$stage/workbench" ./cmd/workbench
cp -R web/dist "$stage/public"
# The runtime image serves these files as UID 65532 even on a restricted build host.
chmod a+rx "$stage/workbench"
chmod -R a+rX "$stage/public"
cp deploy/Dockerfile deploy/compose.yaml deploy/compose.openim.yaml deploy/compose.file-services.yaml deploy/compose.office-assets.yaml deploy/compose.linux-storage.yaml deploy/.dockerignore .env.example "$stage/"
mkdir -p "$stage/deploy"
cp -R deploy/openim "$stage/openim"
cp deploy/init-demo-env.sh deploy/verify.py deploy/onlyoffice.caddy "$stage/deploy/"
cp deploy/prepare-office-assets.py "$stage/deploy/"
cp deploy/file-backup-inventory.sql deploy/file-backup-manifest.py "$stage/deploy/"
cp migrations/0001_case_trace.sql "$stage/init/01-case-schema.sql"
cp migrations/0002_pilot.sql "$stage/init/02-pilot-schema.sql"
cp migrations/0003_chat.sql "$stage/init/03-chat-schema.sql"
cp migrations/0004_directory.sql "$stage/init/04-directory-schema.sql"
cp migrations/0005_file_center.sql "$stage/init/05-file-center-schema.sql"
cp migrations/0006_file_documents.sql "$stage/init/06-file-documents-schema.sql"
cp testdata/case_trace_seed.sql "$stage/init/07-case-fixture.sql"
cp migrations/0007_case_assignment.sql "$stage/init/08-case-assignment-schema.sql"
cp testdata/pilot_seed.sql "$stage/init/09-pilot-fixture.sql"
cp migrations/0008_case_import_center.sql "$stage/init/10-case-import-center-schema.sql"
cp migrations/0009_performance_rules.sql "$stage/init/11-performance-rule-schema.sql"
cp migrations/0010_performance_settlement.sql "$stage/init/12-performance-settlement-schema.sql"
cp migrations/0011_system_administration.sql "$stage/init/13-system-administration-schema.sql"
cp migrations/0012_browser_session.sql "$stage/init/14-browser-session-schema.sql"
cp migrations/0013_chat_access.sql "$stage/init/15-chat-access-schema.sql"
cp migrations/0014_formal_identity.sql "$stage/init/16-formal-identity-schema.sql"
cp migrations/0015_rtx_chat_groups.sql "$stage/init/17-rtx-chat-groups-schema.sql"
cp migrations/0016_rtx_managed_accounts.sql "$stage/init/18-rtx-managed-accounts.sql"
cp migrations/0017_chat_group_management.sql "$stage/init/19-chat-group-management.sql"
cp migrations/0018_file_services.sql "$stage/init/20-file-services-schema.sql"
cp migrations/0019_chat_file_storage.sql "$stage/init/21-chat-file-storage-schema.sql"
cp migrations/0020_case_assignees.sql "$stage/init/22-case-assignees-schema.sql"
cp migrations/0021_operational_workflows.sql "$stage/init/23-operational-workflows-schema.sql"
cp migrations/0022_performance_snapshot.sql "$stage/init/24-performance-snapshot-schema.sql"
cp migrations/0023_cpms_import.sql "$stage/init/25-cpms-import-schema.sql"
cp migrations/0024_cpms_case_workspace.sql "$stage/init/26-cpms-case-workspace-schema.sql"
cp migrations/0025_chat_rules_and_send_requests.sql "$stage/init/27-chat-rules-and-send-requests.sql"
cp migrations/0026_upload_receipts_and_chat_quota.sql "$stage/init/28-upload-receipts-and-chat-quota.sql"
cp migrations/0027_file_policy_revisions_and_index_leases.sql "$stage/init/29-file-policy-revisions-and-index-leases.sql"
cp migrations/0030_notification_preferences.sql "$stage/init/30-notification-preferences-schema.sql"
cp migrations/0031_chat_pins.sql "$stage/init/31-chat-pins-schema.sql"
cp migrations/0032_default_direct_communication.sql "$stage/init/32-default-direct-communication.sql"
cp migrations/0033_workbench_policy_governance.sql "$stage/init/33-workbench-policy-governance.sql"
cp testdata/policy_governance_seed.sql "$stage/init/34-policy-governance-fixture.sql"
cp migrations/0034_case_followups.sql "$stage/init/35-case-followups.sql"
chmod -R a+rX "$stage/init"
COPYFILE_DISABLE=1 tar -czf "$output" -C "$stage" .
