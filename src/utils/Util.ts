// Re-exports the modules Util.ts was split into, so existing imports keep working. New code imports the module itself.
export * from './StringUtils.js'
export * from './ObjectUtils.js'
export * from './AuthorUtils.js'
export * from './AuthorLookup.js'
export * from './EntryChanges.js'
export * from './GithubUrls.js'
export * from './CommandDeploy.js'
export * from '../interaction/LegacyReplies.js'

// Moved to permissions/Permissions.ts; re-exported so existing imports keep working.
export { isAdmin, isModerator, isAuthor, isEndorser, isEditor, canEditSubmission, canPublishSubmission, canSetPrivilegedTags } from '../permissions/Permissions.js'
