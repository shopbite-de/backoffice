/** One-time challenge for a passkey login (no username: the passkey is discoverable). */
export default defineEventHandler(async (event) => {
  try {
    return await inTime(LOGIN_WAIT_MS, (signal) => requestPasskeyOptions("login-options", signal));
  } catch (error) {
    throw loginProblem(event, error);
  }
});
