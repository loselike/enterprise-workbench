package pilot

import "testing"

func TestDirectAuthorizationPriorityAndDirection(t *testing.T) {
	alice := directoryPerson{Code: "alice", Department: "A", Supervisor: true}
	bob := directoryPerson{Code: "bob", Department: "A"}
	carol := directoryPerson{Code: "carol", Department: "B"}
	admin := directoryPerson{Code: "admin", Department: "B", systemAdmin: true}
	same := communicationRule{Kind: "same", Enabled: true, Mask: 15}
	lead := communicationRule{Kind: "lead", Enabled: true, Mask: 11}
	specified := communicationRule{Kind: "specified", Enabled: true, Mask: 1}
	specified.From, specified.To = "A", "B"

	for _, tc := range []struct {
		name       string
		from, to   directoryPerson
		policies   policySet
		wantMask   int
		wantSource string
	}{
		{"person denial overrides supervisor", alice, bob, policySet{rules: []communicationRule{same, lead}, overrides: []personPolicy{{First: "alice", Second: "bob", Mask: 0}}}, 0, "人员设置"},
		{"reverse person override", bob, alice, policySet{rules: []communicationRule{same, lead}, overrides: []personPolicy{{First: "alice", Second: "bob", Mask: 1}}}, 4, "人员设置"},
		{"local rule overrides enterprise rule", alice, bob, policySet{rules: []communicationRule{same, {Kind: "same", Enabled: true, Mask: 0, Scope: "A"}}}, 0, "本部门成员规则"},
		{"local disabled override suppresses enterprise supervisor rule", alice, bob, policySet{rules: []communicationRule{same, lead, {Kind: "lead", Scope: "A"}}}, 15, "部门双向通信"},
		{"local rule does not affect another department", alice, carol, policySet{rules: []communicationRule{{Kind: "same", Enabled: true, Mask: 0, Scope: "A"}}}, 15, "默认双向"},
		{"supervisor overrides department", alice, bob, policySet{rules: []communicationRule{same, lead}}, 11, "上级单向通知"},
		{"reverse supervisor rule", bob, alice, policySet{rules: []communicationRule{same, lead}}, 14, "上级单向通知"},
		{"same department fallback", bob, alice, policySet{rules: []communicationRule{same}}, 15, "部门双向通信"},
		{"explicit cross department rule", alice, carol, policySet{rules: []communicationRule{same, lead, specified}}, 1, "指定部门通信"},
		{"reverse cross department rule", carol, alice, policySet{rules: []communicationRule{specified}}, 4, "指定部门通信"},
		{"cross department defaults to both directions", alice, carol, policySet{rules: []communicationRule{same, lead}}, 15, "默认双向"},
		{"administrator overrides cross department denial", admin, alice, policySet{rules: []communicationRule{{Kind: "specified", Enabled: true, From: "A", To: "B"}}}, 15, "系统管理员"},
		{"employee can always initiate with administrator", alice, admin, policySet{overrides: []personPolicy{{First: "admin", Second: "alice"}}}, 15, "系统管理员"},
		{"self excluded from direct communication", admin, admin, policySet{}, 0, "本人"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mask, source := tc.policies.effective(tc.from, tc.to)
			if mask != tc.wantMask || source != tc.wantSource {
				t.Fatalf("effective = (%d, %q), want (%d, %q)", mask, source, tc.wantMask, tc.wantSource)
			}
		})
	}
}
