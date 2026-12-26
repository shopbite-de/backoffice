<script setup lang="ts">
import { Fingerprint } from "@lucide/vue";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";

useHead({ title: "Anmelden" });
const session = useAuthState();
const username = ref("");
const password = ref("");
const error = ref<string | null>(null);
const pending = ref(false);

/** The server gives up on Shopware after 20 s and says what is wrong; this is for an answer that never comes. */
const request = <T,>(url: string, options: { method?: string; body?: unknown } = {}) =>
  // untyped on purpose, see useBackofficeApi
  ($fetch as unknown as (url: string, options: object) => Promise<T>)(url, {
    ...options,
    signal: AbortSignal.timeout(30_000),
  });
const isTimeout = (e: unknown) =>
  e instanceof Error && [e, e.cause as Error | undefined].some((error) => error?.name === "TimeoutError");
const TOO_SLOW = "Das dauert zu lange. Bitte gleich noch einmal versuchen.";

async function submit() {
  error.value = null;
  pending.value = true;
  try {
    await request("/api/auth/login", {
      method: "POST",
      body: { username: username.value, password: password.value },
    });
    session.value = await request<AuthState>("/api/auth/session");
    await navigateTo("/");
  } catch (e) {
    error.value = isTimeout(e) ? TOO_SLOW : errorMessage(e);
  } finally {
    pending.value = false;
  }
}

// fingerprint / face login (passkey), only where the browser can do it
const canUsePasskey = ref(false);
onMounted(() => (canUsePasskey.value = browserSupportsWebAuthn()));

async function loginWithPasskey() {
  error.value = null;
  pending.value = true;
  try {
    const optionsJSON = await request<Parameters<typeof startAuthentication>[0]["optionsJSON"]>(
      "/api/auth/passkey/options",
      {
        method: "POST",
      },
    );
    const credential = await startAuthentication({ optionsJSON });
    await request("/api/auth/passkey/login", { method: "POST", body: { credential } });
    session.value = await request<AuthState>("/api/auth/session");
    await navigateTo("/");
  } catch (e) {
    error.value = isTimeout(e) ? TOO_SLOW : passkeyErrorMessage(e);
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="mx-auto mt-[10vh] max-w-sm">
    <img
      src="/brand/shopbite-logo.svg"
      alt="ShopBite"
      width="324"
      height="103"
      class="mx-auto mb-8 h-10 w-auto dark:hidden"
    />
    <img
      src="/brand/shopbite-logo-white.svg"
      alt="ShopBite"
      width="324"
      height="103"
      class="mx-auto mb-8 hidden h-10 w-auto dark:block"
    />
    <div class="fixed top-3 right-3"><ColorModeButton /></div>
    <Card>
      <CardHeader>
        <CardTitle><h1 class="text-2xl font-semibold">Anmelden</h1></CardTitle>
        <CardDescription>Backoffice für Ihr Restaurant, mit Ihrem persönlichen Zugang.</CardDescription>
      </CardHeader>
      <CardContent>
        <form class="grid gap-5" @submit.prevent="submit">
          <ErrorAlert :message="error" />
          <div class="grid gap-2">
            <Label for="username">Benutzername oder E-Mail</Label>
            <Input
              id="username"
              v-model="username"
              autocomplete="username"
              autocapitalize="none"
              spellcheck="false"
              required
            />
          </div>
          <div class="grid gap-2">
            <Label for="password">Passwort</Label>
            <Input id="password" v-model="password" type="password" autocomplete="current-password" required />
          </div>
          <Button type="submit" class="w-full" :disabled="pending">Anmelden</Button>
          <template v-if="canUsePasskey">
            <div class="flex items-center gap-3 text-sm text-muted-foreground">
              <Separator class="flex-1" /><span>oder</span><Separator class="flex-1" />
            </div>
            <Button type="button" variant="outline" class="w-full" :disabled="pending" @click="loginWithPasskey">
              <Fingerprint aria-hidden="true" />Mit Fingerabdruck oder Face ID
            </Button>
          </template>
        </form>
      </CardContent>
    </Card>
  </div>
</template>
