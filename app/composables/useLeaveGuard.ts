/**
 * What a page wants to know before the branch is switched, because that mounts it anew and what is typed would be gone:
 * it gets the way to go on, and answers `true` when it asks the person first. Links have the guard of the router.
 */
export const useLeaveGuard = () => useState<((goOn: () => void) => boolean) | null>("leave-guard", () => null);
