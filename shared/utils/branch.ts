/**
 * Request header with the branch (sales channel id) a page shows. The server answers 412 when another branch is
 * active, so nothing is read from or written to a branch the person does not see.
 */
export const BRANCH_HEADER = "x-backoffice-branch";
