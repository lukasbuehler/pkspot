import * as admin from "firebase-admin";
import { setGlobalOptions } from "firebase-functions/v2/options";

setGlobalOptions({ maxInstances: 10, region: "europe-west1" });
admin.initializeApp();

// post functions
export {
  countFollowersOnWrite,
  countFollowingOnWrite,
  countPostLikesOnWrite,
} from "./postFunctions";

// spot functions
export {
  updateSpotFieldsOnWrite,
  updateAllSpotsWithTypesenseFields,
  backfillAllSpotsWithLandingFields,
  auditReservedSpotSlugs,
  detectDuplicateSpots,
} from "./spotFunctions";

export {
  updateAllSpotAddresses,
  // updateAllEmptyAddressesOnSchedule,
} from "./spotAddressFunctions";

export {
  patchCommunityPageOnWrite,
  rebuildCommunityPagesOnImportWrite,
  rebuildAllCommunityPages,
  runCommunityRebuildRequest,
  rebuildCommunityEventPreviewsOnEventWrite,
  getCommunityMergeAdminState,
  setCommunityRegionOverride,
  removeCommunityRegionOverride,
  mergeUnpublishedLocality,
  unmergeUnpublishedLocality,
} from "./communityFunctions";
export {
  reviewCommunityEdit,
  saveCommunityKnowledge,
} from "./communityEditFunctions";

// event functions
export {
  backfillSpotUpcomingEvents,
  countEventRsvpsOnWrite,
  syncSpotUpcomingEventsOnEventWrite,
  updateEventFieldsOnWrite,
  updateAllEventsWithTypesenseFields,
} from "./eventFunctions";
export { backfillEventModel } from "./eventModelMaintenanceFunctions";
export {
  backfillEventTiming,
  backfillEventTimingOnCreate,
} from "./eventTimingMaintenanceFunctions";
export { resolveEventTimeZone } from "./eventTimeZoneFunctions";
export {
  respondToEventOwnershipClaim,
  reviewEventOwnershipClaim,
  submitEventOwnershipClaim,
} from "./eventOwnershipClaimFunctions";
export {
  cancelCommunityEvent,
  createCommunityEvent,
  createFormalEvent,
  demoteCommunityEventsWhenProfileBecomesPrivate,
  listEventSuggestions,
  reviewEventSuggestion,
  submitEventSuggestion,
  updateCommunityEvent,
} from "./eventAuthoringFunctions";
export {
  rebuildEventDiscovery,
  rebuildEventDiscoveryOnCreate,
  syncEventDiscoveryOnEventWrite,
} from "./eventDiscoveryFunctions";
export {
  applyEventOperationalChange,
  onEventLiveUpdateCreate,
  publishEventLiveUpdate,
} from "./eventLiveUpdateFunctions";
export {
  cancelEventRegistration,
  onEventRegistrationPromotion,
  reconcileEventWaitlistOnEventUpdate,
  registerForEvent,
} from "./eventRegistrationFunctions";

export { computeRatingOnWrite } from "./spotRatingFunctions";

// spot edit functions
export {
  applySpotEditOnCreate,
  evaluateSpotEditVotesOnVoteWrite,
  evaluatePendingSpotEditVotesOnSchedule,
  reviewVerifiedSpotEdit,
  setSpotOrganizationRelationship,
} from "./spotEditFunctions";
export { listOrganizationSpotEdits } from "./spotEditReviewFunctions";
export {
  cleanupSpotCreateSubmissions,
  createSpotSubmission,
  getSpotCreationDiagnostics,
  recordSpotCreateGuardBlock,
} from "./spotCreationFunctions";
export {
  previewSpotDuplicateResolution,
  resolveSpotDuplicate,
} from "./spotDuplicateFunctions";
export {
  syncEventOrganizationSnapshots,
  syncVerifiedSpotOrganizationSnapshots,
} from "./organizationFunctions";
export {
  processImportChunkOnCreate,
  retryFailedImportChunksOnCreate,
} from "./importFunctions";
export { getPublicImportProvenance } from "./importProvenanceFunctions";
export {
  backfillPublicImportProvenanceOnCreate,
} from "./importProvenanceMaintenanceFunctions";

// fixes and migrations
export {
  fixSpotLocations,
  fixLocaleMaps,
  backfillSignupNumbers,
  recalculateUserEditStats,
} from "./fixFunctions";
export {
  backfillEditTargetMetadata,
  backfillEditTargetMetadataOnCreate,
} from "./editMaintenanceFunctions";

// storage triggers
export { processVideoUpload } from "./storageFunctions";
export {
  backfillStorageImageSizes,
  processImageUpload,
} from "./imageProcessingFunctions";
export {
  markMediaUploadSafe,
  processMediaIntakeUpload,
  reconcilePublishedMediaReviews,
  runMediaIntakeBackfill,
  runMediaModerationAudit,
} from "./mediaModerationFunctions";
export { markMediaUploadFalsePositive } from "./mediaReviewActionFunctions";
export {
  beginSpotMediaSubmission,
  failSpotMediaSubmissionUploads,
  onSpotMediaSubmissionUploadStatus,
  expireSpotMediaSubmissions,
} from "./spotMediaSubmissionFunctions";

// spot challenge functions
export { setTopChallengesForSpotOnWrite } from "./spotChallengeFunctions";

// media report functions
export {
  onMediaReportCreate,
  onRootMediaReportCreate,
} from "./mediaReportFunctions";
export {
  cleanupMediaReportSubmissionMetadata,
  getOwnMediaReport,
  submitMediaReport,
  withdrawOwnMediaReport,
} from "./mediaReportSubmissionFunctions";
export {
  addSafetyCaseMessage,
  appealSafetyCaseDecision,
  cleanupSafetyCaseSecurityMetadata,
  exchangeSafetyCaseAccessLink,
  getSafetyCaseView,
  submitSafetyCase,
} from "./safetyCaseSubmissionFunctions";
export {
  decideSafetyCase,
  getAdminSafetyCase,
  listSafetyCases,
  restoreSafetyCaseDecision,
  updateSafetyCase,
} from "./safetyCaseAdminFunctions";
export {
  aggregateSafetyCaseMetrics,
  backfillSafetyCases,
  onLegacyMediaReportSafetyCaseCreate,
  onModerationActionSafetyCaseCreate,
  onRootReportSafetyCaseCreate,
  onSpotReportSafetyCaseCreate,
  onUserReportSafetyCaseCreate,
} from "./safetyCaseProjectionFunctions";

// contact message functions
export { onContactMessageCreate } from "./contactMessageFunctions";
export { onContactMessageEmailCreate } from "./contactEmailFunctions";
export {
  onRootReportStaffEmailCreate,
  onLegacyMediaReportStaffEmailCreate,
  onSpotReportStaffEmailWrite,
  onUserReportStaffEmailCreate,
} from "./reportStaffEmailFunctions";
export { onContactMessageReceiptCreate } from "./contactReceiptFunctions";

// spot report functions
export {
  getOwnReportForTarget,
  listMyReports,
  onSpotReportCreate,
  resolveSpotReport,
  submitSpotReport,
  withdrawOwnSpotReport,
} from "./spotReportFunctions";

// moderation action functions
export { handleModerationAction } from "./moderationActionFunctions";
export {
  createSafetyIncident,
  getModerationMediaPreview,
  updateSafetyIncident,
} from "./safetyIncidentFunctions";
export {
  backfillReportReporterIdentities,
  migrateSpotReportsToPublicWarnings,
  resyncReportedSpotsToTypesenseOnCreate,
  runSafetyDataCleanup,
} from "./safetyDataMaintenanceFunctions";

// user report functions
export { onUserReportCreate } from "./userReportFunctions";

// sitemap functions
export { generateSitemapOnSchedule } from "./sitemapFunctions";

// social card functions
// export {
//   generateSocialCards,
//   onUserProfileUpdate,
// } from "./socialCardFunctions";

export { exportMyUserData, finishUserDataExportDeletions } from "./userDataExportFunctions";
export {
  cleanupDeletedAccounts,
  cleanupOnUserDocumentDelete,
  deleteAccount,
} from "./accountDeletionFunctions";
export { assignSignupNumberOnCreate } from "./userSignupFunctions";
// Restore Credentials are intentionally not exported until the security and
// device-transfer checks in DEPLOYMENT_TASKS.md are complete.


export {
  onCheckInCreate,
  syncVisitedSpotsCountOnPrivateDataWrite,
  updateAgePolicy,
  updateAgePolicyV2,
} from "./userFunctions";
export {
  confirmCheckIn,
  deleteAllCheckIns,
  deleteCheckIn,
  recomputeCheckInActivity,
  setCheckInSessionDuration,
} from "./checkInFunctions";
export {
  backfillTrainingSummaries,
  deleteMySpotRank,
  onSessionRecordWrittenUpdateTrainingSummary,
  publishSpotRanksNightly,
  setLocalLegendParticipation,
} from "./trainingSummaryFunctions";
export {
  beginAgeAssuranceV3,
  cleanupAgeAssuranceChallenges,
  invalidateAgeAssuranceApprovals,
  updateAgePolicyV3,
} from "./ageAssuranceFunctions";
export {onUserAgeNotice} from "./ageAccountEmailFunctions";
export {
  confirmAgeAfterHold,
  onAgeRegionWritten,
  onAgeSelfDeclarationSwitchWritten,
  dailyAgeMaintenance,
  refreshAgeEligibility,
  setAgeDeclaration,
} from "./ageEligibilityFunctions";
export {
  beginExternalAgeVerification,
  cleanupExternalAgeVerificationAttempts,
  externalAgeVerificationAvailability,
  externalAgeVerificationStatus,
  oneIdAgeVerificationCallback,
} from "./externalAgeVerificationFunctions";
export {
  activateUserProfilePrivacyCutover,
  backfillPublicUserProfiles,
  getUserProfile,
  syncPublicUserProfileOnWrite,
} from "./userProfileFunctions";

export { refreshFollowerNameOnCreate, syncFollowEdgesOnUserWrite } from "./followEdgeFunctions";

export { cleanupAllOrphanedMedia } from "./mediaCleanupFunctions";

export { cleanupExpiredWeatherCache, getWeather } from "./weatherFunctions";
export {
  cleanupExpiredOsmAmenityCache,
  getOsmAmenityTile,
} from "./osmAmenityFunctions";
export { resolveMapShortLink } from "./mapLinkFunctions";
// The development-only Stripe shop declares Stripe secrets, and the Firebase
// CLI asks for every secret declared by loaded code, even in a filtered deploy.
// Load the shop only where its Functions config sets SUPPORT_SHOP_ENABLED=true,
// so projects without a store never need (or get prompted for) Stripe keys.
if (process.env["SUPPORT_SHOP_ENABLED"] === "true") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const shop = require("./supportShopFunctions") as typeof import("./supportShopFunctions");
  Object.assign(exports, {
    createSupportCheckout: shop.createSupportCheckout,
    listMySupportOrders: shop.listMySupportOrders,
    listSupportOrders: shop.listSupportOrders,
    markSupportOrderFulfilled: shop.markSupportOrderFulfilled,
    stripeSupportWebhook: shop.stripeSupportWebhook,
  });
}
export {
  mintCloudflareSsrAppCheckToken,
} from "./cloudflareSsrAppCheckFunctions";
export { monitoringHealth } from "./monitoringHealthFunction";

export {
  onEventNotificationSourceWrite,
  onEventNotificationSubscriptionWrite,
  onEventRsvpNotificationWrite,
  onFollowRequestNotificationCreate,
  onFollowingNotificationWrite,
  onCommunityInfoNotificationWrite,
  onMediaReportNotificationWrite,
  onRootMediaReportNotificationWrite,
  onModerationActionNotificationCreate,
  onNewFollowerNotificationWrite,
  onImmediateNotificationIntentCreate,
  onNotificationIntentWrite,
  onSpotReportNotificationWrite,
  onSpotEditNotificationWrite,
  sendDueNotificationIntents,
  performNotificationAction,
  getMyEventNotificationMigrationState,
  reconcileMyEventNotifications,
} from "./notificationFunctions";
export {
  migrateCommunityFollowsOnMerge,
  onCommunityEventDiscoveryWrite,
  onCommunitySpotRecommendationWrite,
  sendCommunitySpotDigests,
} from "./communityNotificationFunctions";

export {beginAppleAgeAssurance, finishAppleAgeAssurance} from "./appleAgeAssuranceFunctions";
export {appStoreServerNotifications} from "./appStoreNotificationFunctions";

export {
  enqueueCommunityPlaceLocalization,
  enrichCommunityPlaceLocalizations,
  backfillCommunityPlaceLocalizations,
} from "./communityPlaceLocalizationFunctions";

export { queueSpotPlaceNames, queueEventPlaceNames, enrichEntityPlaceNames, applyEntityPlaceNames,
  publishEntityPlaceNames, backfillEntityPlaceNames } from "./entityPlaceLocalization";

export { plannedSessions, schedulePlannedSessionReminder, refreshPlannedSessionPlans } from "./plannedSessionFunctions";

export { prepareShareCard, shareCardImage, cleanupShareCards, invalidateSpotShareCard, invalidateEventShareCard,
  invalidateCommunityShareCard, invalidateProfileShareCard } from "./shareCards/functions";

export { onEventSuggestionEmailCreate } from "./eventSuggestionEmailFunctions";
