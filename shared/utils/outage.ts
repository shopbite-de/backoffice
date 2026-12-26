/** No answer, or a status that says the server is busy or broken: trying again can help. */
export const isPassing = (status?: number) => !status || status >= 500 || status === 408 || status === 429;
