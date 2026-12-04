// Package authorization evaluates workbench capabilities with Casbin.
package authorization

import (
	_ "embed"
	"fmt"
	"log"

	"github.com/casbin/casbin/v3"
	"github.com/casbin/casbin/v3/model"
	stringadapter "github.com/casbin/casbin/v3/persist/string-adapter"
)

//go:embed model.conf
var modelText string

//go:embed policy.csv
var policyText string

// The model and action definitions are immutable. Per-request facts come from
// PostgreSQL, so a role change does not rely on invalidating a Casbin cache.
var engine = loadPolicy()

func loadPolicy() *casbin.SyncedEnforcer {
	m, err := model.NewModelFromString(modelText)
	if err != nil {
		panic(fmt.Errorf("load authorization model: %w", err))
	}
	enforcer, err := casbin.NewSyncedEnforcer(m, stringadapter.NewAdapter(policyText))
	if err != nil {
		panic(fmt.Errorf("load authorization policy: %w", err))
	}
	return enforcer
}

func allowed(action string, facts any) bool {
	ok, err := engine.Enforce(action, facts)
	if err != nil {
		log.Printf("authorization evaluation failed for %s", action)
	}
	return err == nil && ok
}

type AccountAction string

const (
	ManageAccounts              AccountAction = "account:manage"
	PublishAnnouncement         AccountAction = "company:publish_announcement"
	ReadRoleCatalog             AccountAction = "account:roles"
	ReadAudit                   AccountAction = "account:audit"
	ReviewRTX                   AccountAction = "account:rtx_review"
	EditAccount                 AccountAction = "account:edit_target"
	GrantCrossDepartment        AccountAction = "account:grant_cross_department"
	AccessDepartment            AccountAction = "department:access"
	ManageCommunication         AccountAction = "communication:manage"
	ManageCommunicationPairs    AccountAction = "communication:manage_pairs"
	ManageChatAccess            AccountAction = "communication:manage_chat_access"
	InspectChatAccess           AccountAction = "communication:inspect_access"
	ManagePerformanceRules      AccountAction = "performance:manage_rules"
	SelectPerformanceDepartment AccountAction = "performance:select_department"
	ManageSettlements           AccountAction = "performance:manage_settlements"
)

type Account struct {
	Department, TargetDepartment                      string
	Enabled, SystemAdmin, AuditReader                 bool
	Formal, ConfiguredReviewer, AnnouncementPublisher bool
	SuperAdmin, TargetSystemAdmin, SameAccount        bool
	CommunicationAdmin, RuleAdmin, SettlementAdmin    bool
}

func (a Account) Allows(action AccountAction) bool { return allowed(string(action), a) }

type ChatAction string

const (
	CreateGroup                ChatAction = "chat:create_group"
	CreateCrossDepartmentGroup ChatAction = "chat:create_cross_department_group"
	PreviewAttachment          ChatAction = "chat:preview_attachment"
	DownloadAttachment         ChatAction = "chat:download_attachment"
	InitiateDirectChat         ChatAction = "chat:direct_initiate"
	ReplyToDirectChat          ChatAction = "chat:direct_reply"
)

type Chat struct {
	Preview, Download, CreateGroup, CrossDepartment bool
	Initiate, Reply                                 bool
}

func (c Chat) Allows(action ChatAction) bool { return allowed(string(action), c) }

type GroupAction string

const (
	ReadGroupManagement   GroupAction = "group:manage_roster"
	ConfigureGroup        GroupAction = "group:configure"
	EditGroup             GroupAction = "group:edit"
	InviteGroupMember     GroupAction = "group:invite"
	RemoveGroupMember     GroupAction = "group:remove"
	AssignGroupRole       GroupAction = "group:assign_role"
	InviteCrossDepartment GroupAction = "group:invite_cross_department"
)

type Group struct {
	Role, TargetRole                         string
	Steward, RegisteredRoster, MembersInvite bool
	CrossDepartment, Self, ProtectedSteward  bool
	TargetActive                             bool
}

func (g Group) Allows(action GroupAction) bool { return allowed(string(action), g) }

type DirectRule string

const (
	SystemAdminRule   DirectRule = "system_admin"
	DefaultDirectRule DirectRule = "default"
	PersonRule        DirectRule = "person"
	SpecifiedRule     DirectRule = "specified"
	SupervisorRule    DirectRule = "supervisor"
	DepartmentRule    DirectRule = "department"
)

type DirectRules struct {
	SystemAdmin, Person, Specified, Supervisor, SameDepartment bool
}

// Rule selects the highest priority applicable rule, including explicit
// overrides whose stored mask denies both initiating and replying.
func (rules DirectRules) Rule() DirectRule {
	ok, matched, err := engine.EnforceEx("direct:rule", rules)
	if err != nil {
		log.Print("authorization evaluation failed for direct:rule")
	}
	if err != nil || !ok || len(matched) != 5 {
		return ""
	}
	return DirectRule(matched[2]) // name in the policy definition
}

type FileAction string

const (
	PreviewFile       FileAction = "file:preview"
	DownloadFile      FileAction = "file:download"
	PrintFile         FileAction = "file:print"
	EditFile          FileAction = "file:edit"
	ManageFilePolicy  FileAction = "file:manage_policy"
	SharePersonalFile FileAction = "file:share_personal"
	ManageFileEntry   FileAction = "file:manage_entry"
	BulkDownloadFile  FileAction = "file:bulk_download"
)

type File struct {
	Level                        string
	Download, Print              bool
	Owner, Deleted               bool
	InheritedPolicy, PolicyOwner bool
	CustomPolicy, Restore        bool
	Kind, Space                  string
}

func (f File) Allows(action FileAction) bool { return allowed(string(action), f) }
