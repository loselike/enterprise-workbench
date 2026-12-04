package authorization

import "testing"

func bits(mask, bit uint) bool { return mask&(1<<bit) != 0 }

func TestAccountDecisionsMatchCurrentPolicy(t *testing.T) {
	for mask := uint(0); mask < 1<<12; mask++ {
		a := Account{
			Enabled: bits(mask, 0), SystemAdmin: bits(mask, 1), AuditReader: bits(mask, 2),
			Formal: bits(mask, 3), ConfiguredReviewer: bits(mask, 4), TargetSystemAdmin: bits(mask, 5),
			SameAccount: bits(mask, 6), CommunicationAdmin: bits(mask, 7), RuleAdmin: bits(mask, 8), SettlementAdmin: bits(mask, 9),
			Department: "sales", TargetDepartment: "finance", SuperAdmin: bits(mask, 11),
		}
		if bits(mask, 10) {
			a.TargetDepartment = a.Department
		}
		super := a.Enabled && a.Formal && a.SuperAdmin && a.SystemAdmin
		for action, want := range map[AccountAction]bool{
			ManageAccounts:              a.Enabled && a.SystemAdmin,
			ReadRoleCatalog:             a.Enabled && (a.SystemAdmin || a.AuditReader),
			ReadAudit:                   a.Enabled && a.AuditReader,
			ReviewRTX:                   a.Enabled && a.Formal && a.SystemAdmin && a.ConfiguredReviewer,
			EditAccount:                 a.Enabled && a.SystemAdmin && !a.SameAccount && !a.TargetSystemAdmin,
			GrantCrossDepartment:        a.Enabled && a.SystemAdmin && (a.SameAccount || !a.TargetSystemAdmin),
			AccessDepartment:            a.Enabled,
			ManageCommunication:         a.Enabled && (a.SystemAdmin || a.CommunicationAdmin),
			ManageCommunicationPairs:    a.Enabled && a.SystemAdmin,
			ManageChatAccess:            a.Enabled && a.CommunicationAdmin,
			InspectChatAccess:           a.Enabled && (a.SameAccount || (a.CommunicationAdmin && a.Department == a.TargetDepartment)),
			SelectPerformanceDepartment: super,
			ManagePerformanceRules:      super || (a.Enabled && a.Department == a.TargetDepartment && a.RuleAdmin),
			ManageSettlements:           super || (a.Enabled && a.Department == a.TargetDepartment && a.SettlementAdmin),
		} {
			if got := a.Allows(action); got != want {
				t.Fatalf("%s mask %012b = %t, want %t", action, mask, got, want)
			}
		}
	}
	if (Account{Enabled: true}).Allows(AccessDepartment) || (Account{Enabled: true}).Allows("unknown") {
		t.Fatal("empty department or unknown action was authorized")
	}
}

func TestGroupDecisionsMatchCurrentPolicy(t *testing.T) {
	for _, role := range []string{"", "member", "admin", "owner"} {
		for _, targetRole := range []string{"member", "admin", "owner"} {
			for mask := uint(0); mask < 1<<7; mask++ {
				g := Group{
					Role: role, TargetRole: targetRole, Steward: bits(mask, 0), RegisteredRoster: bits(mask, 1),
					MembersInvite: bits(mask, 2), CrossDepartment: bits(mask, 3), Self: bits(mask, 4),
					ProtectedSteward: bits(mask, 5), TargetActive: bits(mask, 6),
				}
				configure := g.Steward || role == "owner"
				edit := configure || role == "admin"
				invite := edit || (role == "member" && g.MembersInvite)
				for action, want := range map[GroupAction]bool{
					ReadGroupManagement:   g.Steward || (role != "" && !g.RegisteredRoster),
					ConfigureGroup:        configure,
					EditGroup:             edit,
					InviteGroupMember:     invite,
					InviteCrossDepartment: invite && g.CrossDepartment,
					RemoveGroupMember:     !g.Self && !g.ProtectedSteward && targetRole != "owner" && (configure || (role == "admin" && targetRole == "member")),
					AssignGroupRole:       !g.Self && targetRole != "owner" && g.TargetActive && configure,
				} {
					if got := g.Allows(action); got != want {
						t.Fatalf("%s roles %s/%s mask %07b = %t, want %t", action, role, targetRole, mask, got, want)
					}
				}
			}
		}
	}
}

func TestDirectPriority(t *testing.T) {
	for mask := uint(0); mask < 32; mask++ {
		rules := DirectRules{SystemAdmin: bits(mask, 4), Person: bits(mask, 0), Specified: bits(mask, 1), Supervisor: bits(mask, 2), SameDepartment: bits(mask, 3)}
		var want DirectRule
		switch {
		case rules.SystemAdmin:
			want = SystemAdminRule
		case rules.Person:
			want = PersonRule
		case rules.Specified:
			want = SpecifiedRule
		case rules.Supervisor:
			want = SupervisorRule
		case rules.SameDepartment:
			want = DepartmentRule
		default:
			want = DefaultDirectRule
		}
		if got := rules.Rule(); got != want {
			t.Fatalf("mask %04b selected %q, want %q", mask, got, want)
		}
	}
}

func TestFileAndAttachmentActionsRemainIndependent(t *testing.T) {
	for _, level := range []string{"read", "edit", "deny", ""} {
		for mask := uint(0); mask < 64; mask++ {
			f := File{
				Level: level, Download: bits(mask, 0), Print: bits(mask, 1), Owner: bits(mask, 2),
				Deleted: bits(mask, 3), InheritedPolicy: bits(mask, 4), PolicyOwner: bits(mask, 5),
			}
			read := level == "read" || level == "edit"
			for action, want := range map[FileAction]bool{
				PreviewFile: read, DownloadFile: read && f.Download, PrintFile: read && f.Print, EditFile: level == "edit",
				ManageFilePolicy: f.Owner && !f.Deleted && (!f.InheritedPolicy || f.PolicyOwner),
			} {
				if got := f.Allows(action); got != want {
					t.Fatalf("%s level %s mask %06b = %t, want %t", action, level, mask, got, want)
				}
			}
		}
	}
	for mask := uint(0); mask < 128; mask++ {
		f := File{Owner: bits(mask, 0), Deleted: bits(mask, 1), Restore: bits(mask, 2), CustomPolicy: bits(mask, 3), Download: bits(mask, 4)}
		if bits(mask, 5) {
			f.Kind = "file"
		}
		if bits(mask, 6) {
			f.Space = "personal"
		}
		for action, want := range map[FileAction]bool{
			ManageFileEntry:   f.Owner && f.Deleted == f.Restore,
			SharePersonalFile: f.Owner && !f.Deleted && f.Kind == "file" && f.Space == "personal" && !f.CustomPolicy,
			BulkDownloadFile:  f.Download && !f.Deleted && f.Kind == "file",
		} {
			if got := f.Allows(action); got != want {
				t.Fatalf("%s mask %07b = %t, want %t", action, mask, got, want)
			}
		}
	}
	for mask := uint(0); mask < 64; mask++ {
		c := Chat{Preview: bits(mask, 0), Download: bits(mask, 1), CreateGroup: bits(mask, 2), CrossDepartment: bits(mask, 3),
			Initiate: bits(mask, 4), Reply: bits(mask, 5)}
		for action, want := range map[ChatAction]bool{
			PreviewAttachment: c.Preview, DownloadAttachment: c.Download,
			InitiateDirectChat: c.Initiate, ReplyToDirectChat: c.Reply,
			CreateGroup: c.CreateGroup, CreateCrossDepartmentGroup: c.CreateGroup && c.CrossDepartment,
		} {
			if got := c.Allows(action); got != want {
				t.Fatalf("%s mask %04b = %t, want %t", action, mask, got, want)
			}
		}
	}
}
