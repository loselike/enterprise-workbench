package pilot

import (
	"encoding/json"
	"io"
	"io/fs"
	"log"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"workbench.local/workbench/internal/cases"
	"workbench.local/workbench/internal/openim"
	"workbench.local/workbench/internal/telemetry"
)

type service struct {
	db                        *pgxpool.Pool
	formal                    *formalAuth
	rtxReviewerCode           string
	announcementPublisherCode string
	superAdminCode            string
	chatDelivery              *openim.Bridge
	filesConfig               FileServices
}

type action func(http.ResponseWriter, *http.Request, cases.Identity)

func NewRouter(db *pgxpool.Pool, access cases.DemoAccess, web fs.FS, delivery *openim.Bridge, files ...FileServices) http.Handler {
	return newRouter(service{db: db, chatDelivery: delivery, filesConfig: firstFileServices(files)}, access, web)
}

type FormalAdminSettings struct {
	RTXReviewerCode           string
	AnnouncementPublisherCode string
	SuperAdminCode            string
}

func NewFormalRouter(db *pgxpool.Pool, web fs.FS, origin string, key []byte, admins FormalAdminSettings, delivery *openim.Bridge, files ...FileServices) (http.Handler, error) {
	formal, err := newFormalAuth(origin, key)
	if err != nil {
		return nil, err
	}
	return newRouter(service{db: db, formal: formal, rtxReviewerCode: admins.RTXReviewerCode, announcementPublisherCode: admins.AnnouncementPublisherCode, superAdminCode: admins.SuperAdminCode, chatDelivery: delivery, filesConfig: firstFileServices(files)}, cases.DemoAccess{}, web), nil
}

func firstFileServices(files []FileServices) FileServices {
	var config FileServices
	if len(files) > 0 {
		config = files[0]
	}
	return config
}

func newRouter(s service, access cases.DemoAccess, web fs.FS) http.Handler {
	db := s.db
	contentPolicy := s.filesConfig.contentPolicy()
	r := chi.NewRouter()
	r.Use(telemetry.ObserveHTTP)
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Referrer-Policy", "no-referrer")
			if s.formal != nil {
				w.Header().Set("Strict-Transport-Security", "max-age=31536000")
			}
			w.Header().Set("Content-Security-Policy", contentPolicy)
			w.Header().Set("Cache-Control", "no-store")
			next.ServeHTTP(w, req)
		})
	})
	auth := func(handler action) http.HandlerFunc { return s.authorized(access, handler, false) }
	authDepartment := func(handler action) http.HandlerFunc { return auth(departmentAccess(handler)) }
	authAccount := func(handler action) http.HandlerFunc { return s.authorized(access, handler, true) }
	legacy := cases.NewRouter(db, access)
	r.Get("/healthz", legacy.ServeHTTP)
	r.Get("/api/cases/{caseID}/trace", authDepartment(s.caseTrace))
	r.Get("/api/login/config", func(w http.ResponseWriter, req *http.Request) {
		reply(w, http.StatusOK, map[string]bool{"formal": s.formal != nil})
	})
	if s.formal != nil {
		r.Post("/api/login", s.formalSignIn)
		r.Post("/api/login/captcha", s.issueCaptcha)
		r.Post("/api/me/password", authAccount(s.changeFormalPassword))
	} else {
		r.Post("/api/login", s.signIn(access))
	}
	r.Post("/api/logout", s.signOut)
	r.Get("/api/admin/configuration", auth(s.adminConfiguration))
	r.Get("/api/admin/users", auth(s.listAdminAccounts))
	r.Get("/api/admin/roles", auth(s.listAdminRoles))
	r.Put("/api/admin/users/{code}", auth(s.updateAdminAccount))
	r.Put("/api/admin/users/{code}/cross-department-chat", auth(s.setCrossDepartmentChat))
	r.Get("/api/admin/operation-logs", auth(s.listAudit(operationLog)))
	r.Get("/api/admin/login-logs", auth(s.listAudit(loginLog)))
	r.Get("/api/admin/operation-logs/{id}", auth(s.auditDetail(operationLog)))
	r.Get("/api/admin/login-logs/{id}", auth(s.auditDetail(loginLog)))
	r.Post("/api/admin/operation-logs/export", auth(s.exportAudit(operationLog)))
	r.Post("/api/admin/login-logs/export", auth(s.exportAudit(loginLog)))
	r.Get("/api/me", authAccount(func(w http.ResponseWriter, req *http.Request, user cases.Identity) {
		mustChangePassword, _ := req.Context().Value(mustChangePasswordKey{}).(bool)
		s.replyIdentity(w, user, accountAccess(req.Context()), mustChangePassword)
	}))
	r.Get("/api/me/profile", auth(s.personalProfile))
	r.Get("/api/home/access", authDepartment(s.homeAccess))
	r.Get("/api/home/followups", authDepartment(s.followups))
	r.Post("/api/home/followups", authDepartment(s.changeFollowup))
	r.Get("/api/home/tasks", authDepartment(s.homeTasks))
	r.Get("/api/home/announcements", auth(s.listHomeAnnouncements))
	r.Post("/api/home/announcements", auth(s.publishHomeAnnouncement))
	r.Put("/api/home/announcements/{id}/read", auth(s.readHomeAnnouncement))
	r.Get("/api/messages", auth(s.messages))
	r.Post("/api/messages", auth(s.sendMessage))
	r.Get("/api/directory", auth(s.directory))
	r.Get("/api/directory/rule-activity", auth(s.communicationRuleAudit))
	r.Post("/api/directory/presence", auth(s.presence))
	r.Put("/api/directory/people/permissions", auth(s.setPersonCommunication))
	r.Get("/api/directory/communication-pair", auth(s.getCommunicationPair))
	r.Put("/api/directory/communication-pair", auth(s.setCommunicationPair))
	r.Put("/api/directory/rules/{kind}", auth(s.saveCommunicationRule))
	r.Delete("/api/directory/rules/{kind}", auth(s.deleteCommunicationRule))
	r.Get("/api/notifications", auth(s.notifications))
	r.Put("/api/notifications/preferences", auth(s.saveNotificationPreferences))
	r.Get("/api/chat", auth(s.chatThreads))
	r.Put("/api/chat/{thread}/pin", auth(s.saveChatPin))
	r.Put("/api/chat/{thread}/notification-mode", auth(s.saveChatNotificationMode))
	r.Put("/api/chat/{thread}/notification-announcement", auth(s.readGroupNotificationAnnouncement))
	r.Get("/api/chat/search", auth(s.searchConversations))
	r.Get("/api/chat/access", auth(s.ownChatAccess))
	r.Get("/api/chat/group-candidates", auth(s.chatGroupCandidates))
	r.Post("/api/chat/groups", auth(s.createChatGroup))
	r.Put("/api/directory/people/chat-access", auth(s.setChatAccess))
	r.Get("/api/chat/{thread}", auth(s.chatMessages))
	if s.chatDelivery != nil {
		r.Get("/api/chat/events", auth(s.chatInboxEvents))
		r.Get("/api/chat/{thread}/events", auth(s.chatEvents))
		r.Post("/api/openim/callback/callbackAfterSendSingleMsgCommand", s.chatDelivery.Callback)
	}
	r.Get("/api/chat/{thread}/group-management", auth(s.getGroupManagement))
	r.Put("/api/chat/{thread}/group-management", auth(s.setGroupManagement))
	r.Get("/api/chat/{thread}/group-management/candidates", auth(s.groupInviteCandidates))
	r.Post("/api/chat/{thread}/group-management/members", auth(s.changeGroupMembers))
	r.Get("/api/chat/{thread}/history", auth(s.chatHistory))
	r.Get("/api/chat/{thread}/context", auth(s.chatMessageContext))
	r.Post("/api/chat/{thread}", auth(s.postChat))
	r.Post("/api/chat/{thread}/read", auth(s.readChat))
	r.Get("/api/chat/{thread}/attachments/{messageID}", auth(s.chatAttachment))
	r.Get("/api/chat/{thread}/attachments/{messageID}/preview", auth(s.chatAttachmentPreview))
	r.Get("/api/file-center", authDepartment(s.fileCenterList))
	r.Get("/api/file-center/config", authDepartment(s.fileCenterConfig))
	r.Get("/api/file-center/ownership", authDepartment(s.fileOwnership))
	r.Put("/api/file-center/{id}/ownership", authDepartment(s.transferFileOwnership))
	r.Get("/api/file-center/quota", authDepartment(s.departmentStorageQuota))
	r.Get("/api/file-center/search", authDepartment(s.fileCenterSearch))
	if s.filesConfig.office != nil {
		r.Post("/api/file-center/{id}/office", authDepartment(s.openOfficeDocument))
		if s.filesConfig.office.converter != nil {
			r.Post("/api/file-center/{id}/office/first-page", authDepartment(s.officeFirstPage))
		}
	}
	r.Post("/api/file-center/upload", authDepartment(s.fileCenterUpload))
	r.Get("/api/file-center/upload-receipt", authDepartment(s.fileCenterUploadReceipt))
	r.Post("/api/file-center/upload-check", authDepartment(s.fileCenterUploadCheck))
	r.Post("/api/file-center/folders", authDepartment(s.fileCenterFolder))
	r.Post("/api/file-center/download", authDepartment(s.bulkFileContent))
	r.Get("/api/file-center/smb", authDepartment(s.smbList))
	r.Get("/api/file-center/smb/content", authDepartment(s.smbDownload))
	r.Get("/api/file-center/smb/preview", authDepartment(s.smbPreview))
	r.Get("/api/file-center/smb/activity", authDepartment(s.smbActivity))
	r.Post("/api/file-center/smb", authDepartment(s.smbCreate))
	r.Post("/api/file-center/actions", authDepartment(s.fileCenterAction))
	r.Get("/api/file-center/{id}", authDepartment(s.fileCenterDetail))
	r.Get("/api/file-center/{id}/content", authDepartment(s.fileCenterContent))
	r.Get("/api/file-center/{id}/preview", authDepartment(s.fileCenterTextPreview))
	r.Get("/api/file-center/{id}/pdf", authDepartment(s.filePDFInfo))
	r.Get("/api/file-center/{id}/pdf/page", authDepartment(s.filePDFPage))
	r.Get("/api/file-center/{id}/print", authDepartment(s.filePDFPrint))
	r.Put("/api/file-center/{id}/permissions", authDepartment(s.saveFilePermissions))
	r.Get("/api/file-center/{id}/versions", authDepartment(s.fileVersions))
	r.Post("/api/file-center/{id}/versions", authDepartment(s.uploadFileVersion))
	r.Post("/api/file-center/{id}/versions/{version}/restore", authDepartment(s.restoreFileVersion))

	r.Put("/api/file-center/{id}/favorite", authDepartment(s.fileCenterFavorite))
	r.Put("/api/file-center/{id}/shares", authDepartment(s.fileCenterShares))
	r.Get("/api/files", authDepartment(s.files))
	r.Post("/api/files", authDepartment(s.uploadFile))
	r.Get("/api/files/{id}", authDepartment(s.downloadFile))
	r.Get("/api/cases", authDepartment(s.listCases))
	r.Get("/api/cases/capabilities", authDepartment(s.caseCapabilities))
	r.Get("/api/cases/workspace", authDepartment(s.caseWorkspace))
	r.Get("/api/cases/workspace/options", authDepartment(s.caseWorkspaceOptions))
	r.Post("/api/cases/{caseID}/assignments", authDepartment(s.caseAction(caseAssignPermission, s.assign)))
	r.Get("/api/cases/assignment-workspace", authDepartment(s.assignmentWorkspace))
	r.Get("/api/cases/assignment-people", authDepartment(s.listAssignmentPeople))
	r.Get("/api/cases/assignment-tasks", authDepartment(s.listAssignmentTasks))
	r.Get("/api/cases/assignment-tasks/{taskID}", authDepartment(s.assignmentTaskDetail))
	r.Post("/api/cases/assignment-tasks", authDepartment(s.caseAction(caseAssignPermission, s.submitAssignmentBatch)))
	r.Post("/api/cases/assignment-tasks/preview", authDepartment(s.caseAction(caseAssignPermission, s.previewAssignmentBatch)))
	r.Get("/api/cases/assignment-roster/template", authDepartment(s.caseAction(caseAssignPermission, s.assignmentRosterTemplate)))
	r.Post("/api/cases/assignment-roster/preview", authDepartment(s.caseAction(caseAssignPermission, s.previewAssignmentRoster)))
	r.Get("/api/cases/imports/template", authDepartment(s.caseAction(caseImportPermission, s.caseTemplate)))
	r.Post("/api/cases/imports/preview", authDepartment(s.caseAction(caseImportPermission, s.previewCases)))
	r.Post("/api/cases/imports", authDepartment(s.caseAction(caseImportPermission, s.importCases)))
	r.Post("/api/cases/import-center/files", authDepartment(s.caseAction(caseImportPermission, s.inspectImportFile)))
	r.Post("/api/cases/import-center/template-check", authDepartment(s.caseAction(caseImportPermission, s.checkCCDSTemplate)))
	r.Post("/api/cases/import-center/previews", authDepartment(s.caseAction(caseImportPermission, s.previewImportFile)))
	r.Get("/api/cases/import-center/jobs", authDepartment(s.listImportJobs))
	r.Get("/api/cases/import-center/jobs/{jobID}", authDepartment(s.importJobDetail))
	r.Post("/api/cases/import-center/jobs/{jobID}/commit", authDepartment(s.caseAction(caseImportPermission, s.commitImportJob)))
	r.Post("/api/cases/import-center/jobs/{jobID}/retry", authDepartment(s.caseAction(caseImportPermission, s.retryImportRows)))
	authPerformance := func(handler action) http.HandlerFunc { return authDepartment(s.performanceScope(handler)) }
	r.Get("/api/performance/departments", authDepartment(s.listPerformanceDepartments))
	r.Get("/api/performance", authPerformance(s.performance))
	r.Get("/api/performance/import-access", authPerformance(s.performanceImportAccess))
	r.Get("/api/performance/import-template", authPerformance(s.performanceImportTemplate))
	r.Post("/api/performance/import-preview", authPerformance(s.previewPerformanceSnapshot))
	r.Post("/api/performance/import-commit", authPerformance(s.commitPerformanceSnapshot))
	r.Get("/api/performance/cpms-imports/{kind}", authPerformance(s.cpmsAccess(s.cpmsImportHistory)))
	r.Post("/api/performance/cpms-imports/{kind}/preview", authPerformance(s.cpmsAccess(s.previewCPMSImport)))
	r.Post("/api/performance/cpms-imports/{kind}/commit", authPerformance(s.cpmsAccess(s.commitCPMSImport)))
	r.Get("/api/performance/cpms-imports/{kind}/{fileID}", authPerformance(s.cpmsAccess(s.cpmsImportDetail)))
	r.Post("/api/performance/cpms-imports/{kind}/{fileID}/withdraw", authPerformance(s.cpmsAccess(s.withdrawCPMSImport)))
	r.Get("/api/performance/overview", authPerformance(s.performanceOverview))
	r.Get("/api/performance/rules", authPerformance(s.listPerformanceRules))
	r.Get("/api/performance/rules/{ruleID}", authPerformance(s.performanceRuleDetail))
	r.Post("/api/performance/rules", authPerformance(s.createPerformanceRule))
	r.Put("/api/performance/rules/{ruleID}/draft", authPerformance(s.savePerformanceRuleDraft))
	r.Post("/api/performance/rules/{ruleID}/publish", authPerformance(s.publishPerformanceRule))
	r.Get("/api/performance/settlements", authPerformance(s.settlementWorkspace))
	r.Post("/api/performance/settlements", authPerformance(s.createSettlement))
	r.Get("/api/performance/settlements/payroll", authPerformance(s.exportSettlementPayroll))
	r.Get("/api/performance/settlements/{settlementID}/adjustments", authPerformance(s.settlementAdjustmentHistory))
	r.Post("/api/performance/settlements/{settlementID}/adjustments", authPerformance(s.addSettlementAdjustment))
	r.Post("/api/performance/settlements/{settlementID}/lock", authPerformance(s.lockSettlement))

	static := http.FileServer(http.FS(web))
	r.Get("/", static.ServeHTTP)
	r.Get("/assets/*", static.ServeHTTP)
	return r
}

func reply(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Print("pilot response could not be written")
	}
}

func failure(w http.ResponseWriter, status int, message string) {
	reply(w, status, map[string]string{"error": message})
}

func unavailable(w http.ResponseWriter, operation string) {
	log.Printf("pilot operation failed: %s", operation)
	failure(w, http.StatusServiceUnavailable, "服务暂时无法完成此操作")
}

func readJSON(w http.ResponseWriter, req *http.Request, dst any) bool {
	return readJSONLimit(w, req, dst, 8<<10)
}

func readJSONLimit(w http.ResponseWriter, req *http.Request, dst any, limit int64) bool {
	decoder := json.NewDecoder(http.MaxBytesReader(w, req.Body, limit))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil || decoder.Decode(new(any)) != io.EOF {
		failure(w, http.StatusBadRequest, "请检查提交内容")
		return false
	}
	return true
}
