# ShopBite Backoffice (PoC)

Einfache Verwaltung für das Personal eines Restaurants: Bestellungen von heute, Bestellannahme, Speisekarte mit vollständigem Gericht-Editor, Abschnitte, Öffnungszeiten. Ersetzt im Restaurant die Shopware Administration; Shopware bleibt der Commerce-Kern. Jede Restaurant-Installation (Shopware, Storefront pro Filiale, Order Printer) bekommt ihr eigenes Backoffice. Entscheidung: `docs/adr/0001-eigenes-backoffice-statt-shopware-admin.md`, Fahrplan: `docs/plan.md`.

- **Ausprobieren:** Der [Quickstart](https://github.com/shopbite-de/shopbite) startet mit `docker compose up -d` das ganze ShopBite auf dem eigenen Rechner, auch dieses Backoffice, auf http://localhost:3010 mit den Beispielkonten `chef` (Management) und `theke` (Personal), Passwort `shopbite`.
- **Dokumentation:** [Was ShopBite ist und wie die Teile zusammenspielen](https://shopbite.de/docs/intro), [Konten im Backoffice](https://shopbite.de/docs/shopware/plugin-installation#konten-im-backoffice) und [Backoffice betreiben](https://shopbite.de/docs/shopware/plugin-installation#backoffice-betreiben).
- **Demo:** [demo.shopbite.de](https://demo.shopbite.de) zeigt den Shop, wie Gäste ihn sehen.

## Starten

Gegen die Shopware aus dem Quickstart:

```bash
cd ../shopbite && docker compose up -d --scale backoffice=0   # Shopware :8000, Storefront :3000; Port 3010 bleibt frei
cd ../backoffice
python3 -I scripts/add-poc-channel.py http://localhost:8000   # zweite Filiale "ShopBite Abholung"
python3 -I scripts/create-poc-users.py http://localhost:8000  # Benutzer `abholung` für die zweite Filiale
cp .env.example .env                                          # NUXT_SESSION_PASSWORD setzen (openssl rand -hex 32), NUXT_SALES_CHANNELS optional
bun install
bun run dev                                                   # http://localhost:3010
```

| Benutzername | Passwort | Rolle | Filiale | sieht |
|---|---|---|---|---|
| `chef` | `shopbite` | Management | alle | Heute, Reservierungen mit Räumen, Tischen und Einstellungen, Speisekarte, Öffnungszeiten |
| `theke` | `shopbite` | Personal | ShopBite | Heute (Bestellungen, Bestellannahme, Liefer- und Abholzeit), Reservierungen |
| `abholung` | `shopbite` | Personal | ShopBite Abholung | Heute |
| `admin` | `shopbite` | Shopware-Admin | alle | alles (nur zum Vergleich) |

Die Filiale steht im Custom Field `shopbite_sales_channel_ids` des Shopware-Benutzers. Personal ohne Filiale kommt nicht hinein. `chef` und `theke` legt der Quickstart an; das Skript lässt beide, wie sie sind.

Testbestellung: `SW_ACCESS_KEY=… scripts/place-test-order.sh SB-3` (Access Key aus `/config/storefront.env` des Stacks).

## Mit echten Daten testen

Eine zweite lokale Shopware auf Port 8100 mit der echten Karte eines ShopBite-Shops (nur der öffentliche Katalog aus der Store API, keine Kunden, keine Bestellungen):

```bash
cd ../shopbite
docker compose -p sb-real-menu -f compose.yaml -f ../backoffice/scripts/compose.real-menu.yaml up -d
cd ../backoffice
# Shopware-URL, Access Key (steht im HTML der Storefront) und Menü-Kategorie des Shops
python3 -I scripts/import-from-shop.py --source https://… --key SWSC… --source-menu <id>   # Abschnitte, Gerichte, Varianten, Extras, Eigenschaften
python3 -I scripts/add-poc-channel.py http://localhost:8100    # zweite Filiale
python3 -I scripts/create-poc-users.py http://localhost:8100   # abholung; chef und theke gibt es schon
# .env: NUXT_SHOPWARE_URL=http://localhost:8100, NUXT_RESTAURANT_NAME=Mein Restaurant
```

Auch hier gehört `--scale backoffice=0` an das `up -d`, sonst belegt das Backoffice des Quickstarts Port 3010.

Rundlauf-Test über die ganze Karte (lädt jedes Gericht und speichert es unverändert, Shopware muss danach identisch sein): `bun run roundtrip --shopware http://localhost:8100`; ohne die Option prüft er den Quickstart auf Port 8000.

Erneut ausführen aktualisiert die Daten. Funktioniert mit jedem ShopBite-Shop, es liest nur den öffentlichen Katalog. Extras, die im Shop als Product Stream gepflegt sind, kommen als feste Liste an (backoffice#11). Entfernen: `docker compose -p sb-real-menu down -v`.

## Reservierungen

Das Reservierungsbuch ersetzt das Buch neben der Kasse: Das Personal trägt ein, was am Telefon vereinbart wird, Gäste sehen davon nichts, solange Anfragen aus dem Shop nicht eingeschaltet sind. Es braucht ein ShopBite-Plugin neuer als 1.18.0; mit einem älteren zeigt das Backoffice nichts davon. Deshalb zuerst das Plugin aktualisieren, dann das Backoffice.

1. Das Management öffnet im Menü „Reservierungen einrichten“ und schaltet das Buch für die Filiale ein.
2. Danach kommen Räume und Tische, jeder Tisch mit „von … bis … Personen“.
3. Unter „Einstellungen“ stehen, wie lange Gäste je nach Personenzahl bleiben und nach wie vielen Tagen ihre Daten gelöscht werden.

Die Seite „Reservierungen“ zeigt einen Tag, zuerst heute. Auf Tablet und Computer ist er ein Zeitplan: eine Zeile je Tisch, die Uhrzeit läuft nach rechts. Ein Tipp auf eine freie Stelle beginnt eine Reservierung mit Tisch und Uhrzeit, ein Tipp auf einen Balken öffnet sie. Zeiten, in denen geschlossen ist, sind grau gestreift; an einem Ruhetag oder Feiertag steht der Grund über den Uhrzeiten. Reservierungen darin bleiben stehen und lassen sich wie alle anderen bearbeiten. Daneben steht „Als Nächstes“ mit „Gäste sind da“ bei denen, die jetzt kommen. Auf dem Handy steht dieselbe Liste allein, die Tische sind einen Tipp entfernt. „Gäste jetzt setzen“ ist für Gäste ohne Reservierung. In der geöffneten Reservierung stehen die übrigen Schritte („Gäste sind weg“, „Nicht gekommen“, „Ändern“, „Stornieren“); „Rückgängig“ nimmt den letzten zurück. Ob ein Tisch frei ist und welcher vorgeschlagen wird, entscheidet das Plugin. Das Löschen läuft über die geplanten Aufgaben von Shopware; laufen sie nicht, sagt die Seite es.

### Tischanfragen aus dem Shop

Gäste können im Shop nach einem Tisch fragen, wenn das Management das unter „Reservierungen einrichten“ einschaltet. Es braucht ein ShopBite-Plugin, das Tischanfragen kennt; mit einem älteren zeigt das Backoffice nichts davon. Vorher muss jede Reservierung im Buch stehen, auch jede vom Telefon, sonst bekommt ein Gast einen vergebenen Tisch angeboten.

Eine neue Anfrage klingelt auf „Heute“ und auf der Seite „Reservierungen“, die Zahl der offenen Anfragen steht auf jeder Seite im Menü. Unter „Anfragen“ stehen sie mit Tag, Uhrzeit, Personen, Telefon, Notiz, geplantem Tisch und der Zeit, bis zu der der Tisch gehalten wird, die dringendste oben. „Zusagen“ gilt sofort. „Ablehnen“ lässt sich 8 Sekunden lang mit „Rückgängig“ zurücknehmen, danach nicht mehr; solange die Anfrage geöffnet ist, wird noch nichts gesendet. „1 weitere mit dieser Nummer“ heißt: Unter derselben Telefonnummer wartet noch eine Anfrage, ein Rückruf hilft. Wer die Anfragen wieder ausschaltet, kann die offenen noch beantworten, und Gäste können sie noch stornieren. Ist die Zeit vorbei, kann noch zugesagt werden, solange der Besuch nicht begonnen hat; ist der Tisch dann vergeben, bietet die Seite freie an. Gäste sehen die Antwort auf ihrer Seite im Shop, eine Mail bekommen sie nicht.

### Nachrichten aufs Handy

Unter „Reservierungen einrichten“ schaltet das Management Nachrichten an Gäste ein: Wer im Shop nach einem Tisch gefragt und die Nachrichten auf seinem Gerät erlaubt hat, erfährt dort von Zusage, Absage und Verschiebung, mit einem ShopBite-Plugin neuer als 1.22.0 auch, wenn das Restaurant seinen Tisch storniert, und wird 24 und 2 Stunden vor dem Besuch erinnert. Das ersetzt keinen Anruf, wenn es eilt. Mit 1.22.0 selbst bekommt der Gast keine Nachricht, wenn das Personal seinen Tisch storniert: Dann anrufen, so steht es dort auch neben dem Schalter. Es braucht ein ShopBite-Plugin ab 1.22.0, mit einem älteren fehlt der Schalter, und einen Shop, der die Nachrichten anbietet, sonst bekommt niemand welche. Vor dem Einschalten muss die Datenschutzerklärung sie nennen; was hineingehört, steht in der [README des Plugins](https://github.com/shopbite-de/shopware-plugin#messages-to-guests). Wer ausschaltet, auch das ganze Reservierungsbuch, beendet die Nachrichten für alle Gäste: Das Plugin vergisst ihre Geräte, und nach dem Wiedereinschalten müssen sie sie selbst neu erlauben. Sind nur die Anfragen aus, bleiben die Nachrichten für die, die vorher gefragt haben.

## Anmeldung mit Fingerabdruck oder Face ID

Unter „Mein Zugang“ richtet jede Person ihr Gerät einmal ein, danach meldet sie sich ohne Passwort an (Passkey, WebAuthn). Die Prüfung macht das ShopBite-Plugin (shopware-plugin#38), das Backoffice reicht nur durch. Vor dem Einrichten fragt das Backoffice noch einmal nach dem Passwort: das Plugin verlangt dafür eine frische Passwortprüfung (Token mit Scope `user-verified`), die nur für diese eine Einrichtung gilt. Ändert sich das Passwort oder wird der Zugang gesperrt, entfernt das Plugin alle Passkeys der Person. Voraussetzung in der Plugin-Konfiguration der Shopware: Host des Backoffice als Relying-Party-ID und seine URL als Origin, lokal:

```bash
docker exec -w /var/www/html sb-real-menu-shopware-1 php bin/console system:config:set ShopBitePlugin.config.passkeyRpId localhost
docker exec -w /var/www/html sb-real-menu-shopware-1 php bin/console system:config:set ShopBitePlugin.config.passkeyOrigins http://localhost:3010
```

Getestet mit einem virtuellen Authenticator in Chromium (Einrichten, Anmelden, Entfernen, Wiederverwendung der Signatur, gesperrter Benutzer).

## Als App installieren (PWA)

Das Backoffice lässt sich auf Handy, Tablet und PC als App installieren (eigenes Symbol, ohne Browserleiste): Chrome/Edge/Android über „App installieren“ in der Seitenleiste bzw. unter „Mein Zugang“, iPhone/iPad über Teilen › „Zum Home-Bildschirm“. Der Service Worker hält nur die App-Hülle vor, keine Daten. Ohne Netz zeigt die App „Keine Verbindung“ und macht weiter, sobald das Netz zurück ist. Auf „Heute“ hält der Schalter „Bildschirm anlassen“ das Küchentablet wach (pro Gerät gemerkt). Geprüft am Produktions-Build mit Chromium: installierbar ohne Fehler (`Page.getInstallabilityErrors`), keine API-Antwort im Cache, Offline-Seite und Rückkehr.

## Konfiguration

| Env | Bedeutung |
|---|---|
| `NUXT_SHOPWARE_URL` | Shopware dieses Restaurants, im Stack die interne Adresse |
| `NUXT_RESTAURANT_NAME` | Name im Kopf der Seite |
| `NUXT_SALES_CHANNELS` | optional `channelId,…`, Auswahl und Reihenfolge der Filialen; leer = alle aktiven Sales Channels. Die Speisekarte jeder Filiale kommt aus der Plugin-Konfiguration („Kategorie der Speisekarte“, sonst die Navigationskategorie); `channelId:menuCategoryId` überschreibt sie |
| `NUXT_STOREFRONT_URLS` | optional, die Storefronts der Installation mit Komma getrennt (z. B. `https://mein-restaurant.de`); nach jeder Änderung an Karte, Bestellschalter, Liefer- oder Abholzeit, Öffnungszeiten oder Schließtagen leert das Backoffice ihren Cache, sonst sehen Gäste die Änderung erst später (Karte und Navigation nach bis zu 24 Stunden, Bestellschalter, Liefer- und Abholzeit nach bis zu 60 Sekunden, Öffnungszeiten und Schließtage nach bis zu 5 Minuten) |
| `NUXT_CACHE_PURGE_SECRET` | derselbe Schlüssel wie `NUXT_CACHE_PURGE_SECRET` in den Storefronts (`openssl rand -hex 32`) |
| `NUXT_SESSION_PASSWORD` | Schlüssel für das Session-Cookie, mindestens 32 zufällige Zeichen (`openssl rand -hex 32`); Platzhalter und einfache Muster lassen den Server nicht starten |
| `NUXT_ORIGIN` | öffentliche Adresse des Backoffice (z. B. `https://backoffice.mein-restaurant.de`, mehrere mit Komma); schreibende `/api`-Anfragen von anderen Seiten werden abgelehnt. Leer = Vergleich mit dem `Host`-Header |
| `NUXT_TRUSTED_PROXIES` | Anzahl Reverse Proxies vor dem Container, die `X-Forwarded-For` ergänzen (Standard `1`, Traefik); das Login-Rate-Limit nimmt den Eintrag, den der äußerste davon angehängt hat. `0` = direkt erreichbar |
| `NUXT_SESSION_SECURE` | `false` nur für einen lokalen Stack ohne HTTPS (Quickstart), sonst weglassen |

## Betrieb (Docker)

Das Image `ghcr.io/shopbite-de/backoffice` entsteht bei jedem Merge auf `main` (`edge`) und bei Tags `vX.Y.Z` (`X.Y.Z`, `X.Y`, `latest`). Es läuft als Benutzer `bun`, schreibt nichts ins Dateisystem (`read_only` geht) und lauscht auf Port 3000; `GET /healthz` ist der Healthcheck. Das Image ist öffentlich, der Server braucht keinen Zugang zu ghcr.io.

Ein zusätzlicher Dienst im Stack des Restaurants, neben Shopware, Storefront und Order Printer:

```yaml
  backoffice:
    image: ghcr.io/shopbite-de/backoffice:edge
    restart: unless-stopped
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    environment:
      NUXT_SHOPWARE_URL: http://web:8000            # Shopware im selben Stack
      NUXT_RESTAURANT_NAME: Mein Restaurant
      NUXT_SALES_CHANNELS: ""                       # leer = alle aktiven Filialen
      NUXT_SESSION_PASSWORD: ${BACKOFFICE_SESSION_PASSWORD}   # openssl rand -hex 32
      NUXT_ORIGIN: https://backoffice.mein-restaurant.de      # öffentliche Adresse, Schreibzugriffe nur von hier
      NUXT_TRUSTED_PROXIES: "1"                     # Reverse Proxies vor dem Container (Traefik)
      NUXT_STOREFRONT_URLS: https://mein-restaurant.de
      NUXT_CACHE_PURGE_SECRET: ${CACHE_PURGE_SECRET}          # derselbe Wert wie in der Storefront
```

Wichtig:

- Nur über HTTPS hinter dem Reverse Proxy (Traefik in Dokploy) erreichbar machen, z. B. `backoffice.mein-restaurant.de`. Das Session-Cookie ist `Secure`, die Passkey-Anmeldung braucht HTTPS. Das Login-Rate-Limit nimmt die IP, die der eigene Reverse Proxy in `X-Forwarded-For` anhängt (der Eintrag ganz rechts, bei `NUXT_TRUSTED_PROXIES=2` der zweite von rechts); was der Browser selbst mitschickt, zählt nicht. Ohne Proxy davor `NUXT_TRUSTED_PROXIES=0`.
- `NUXT_ORIGIN` auf die öffentliche Adresse setzen: Schreibende Anfragen an `/api` (auch der Login) werden nur angenommen, wenn der Browser sie als von dieser Adresse kommend ausweist (`Origin` oder `Sec-Fetch-Site: same-origin`). Leer vergleicht mit dem `Host`-Header, den Traefik unverändert weitergibt.
- `NUXT_SESSION_PASSWORD` zufällig erzeugen (`openssl rand -hex 32`): Platzhalter wie der alte Wert aus `.env.example` oder einfache Muster lassen den Server nicht starten.
- Für Passkeys in der Plugin-Konfiguration `passkeyRpId` (Host des Backoffice) und `passkeyOrigins` (`https://…`) setzen.
- Benutzer legt das Plugin an (`bin/console shopbite:staff:create`), das Backoffice kann das nicht.
- Shopware Administration und Admin API von außen sperren, sobald das Personal nur noch das Backoffice nutzt (shopware#13): Das Backoffice erzwingt die Filialbindung, Shopware nicht.

Lokal ausprobieren: `docker build -t backoffice .` und `docker run --network host -e PORT=3030 -e NUXT_SHOPWARE_URL=http://localhost:8000 -e NUXT_SESSION_PASSWORD=$(openssl rand -hex 32) backoffice`, dann http://localhost:3030 (Chrome akzeptiert das `Secure`-Cookie auf localhost).

## Aufbau

- `server/utils/profile.ts`: Rolle, Bereiche und Filialen aus `/api/_info/me`; `server/middleware/auth.ts` ordnet jedem API-Bereich die nötige Rolle zu.
- `shared/utils/labels.ts`: fester Katalog der Allergene und Zusatzstoffe mit Kürzeln.
- `shared/utils/leadTimes.ts`: Liefer- und Abholzeit pro Versandart (Custom Field `shopbite_fulfillment` und Shopware-Lieferzeit der Versandart, gesetzt über das ShopBite-Plugin); die Zeit gilt in jeder Filiale mit dieser Versandart.
- `shared/utils/openingWeek.ts`: was unter „Öffnungszeiten“ eingetragen werden kann, auch über Mitternacht (18:00 bis 02:00) und bis Mitternacht (00:00), was abgelehnt wird (Überschneidungen, auch von Sonntag auf Montag) und was gilt, wenn zwei Personen gleichzeitig speichern.
- `server/utils/preorderDays.ts`: Wie viele Tage vorher Gäste bestellen können (Abschnitt „Vorbestellungen“ unter „Öffnungszeiten“, Einstellung `preorderDays` des Plugins ab 1.17.0; mit einem älteren fehlt der Abschnitt). Nennt den letzten Tag, für den Gäste bestellen können, nach Öffnungszeiten und Schließtagen. Ändern kann es nur das Management.
- `server/utils/preorders.ts`: Bestellungen für einen anderen Tag (Custom Fields `shopbite_wished_at` und `shopbite_print_at` des Plugins). „Heute“ zeigt, was heute fällig ist, spätere Tage stehen in einer eigenen Liste; dazu, was über den Bon gesagt wird und was passiert, wenn sich eine Bestellung zwischen Frage und Bestätigung geändert hat. Ohne die Felder ändert sich nichts.
- `server/utils/printerOff.ts`: ab wann der Bondrucker an sein sollte. Der Bon einer Bestellung für einen anderen Tag ist schon um 06:00 Uhr fällig; bis die Filiale zehn Minuten geöffnet hat oder die Küche anfangen muss, steht dort „Bon druckt, sobald der Drucker an ist“, ohne Warnung und ohne Ton. Lassen sich Öffnungszeiten oder Lieferzeit nicht lesen, kommt die Warnung zu früh statt nie.
- `server/utils/reservations.ts`: Reservierungen. Tabellen für den Stand einer Reservierung und ihre Schritte, die Tische in diesem Moment, die Uhrzeiten zur Auswahl und die Meldungen des Plugins; was die Seite wann zeigt, steht in `app/composables/useReservationDay.ts`.
- `server/utils/orderingPause.ts`: wann der Shop geöffnet hat, aus Öffnungszeiten und Feiertagen in der Zeitzone des Shops, und daraus das Ende der Pause „Bis heute Abend pausieren“: Ende der letzten Öffnungszeit von heute (auch nach Mitternacht), sonst Mitternacht. Danach gelten von selbst wieder die Öffnungszeiten. Den Knopf gibt es nur mit einem ShopBite-Plugin, das `orderingPausedUntil` kennt, und solange heute noch geöffnet ist oder wird, also nicht am Feiertag, am Ruhetag und nach Ladenschluss.
- `server/utils/openingStatus.ts`: ob der Shop gerade offen ist, für die Karte auf „Heute“, mit denselben Regeln und Worten wie die Storefront. Liest Öffnungszeiten und Feiertage wie die Storefront über die Store API des Plugins, mit der eigenen Anmeldung über Shopwares Proxy (`sales_channel:read`), also auch für die Rolle Personal.
- `server/utils/adminApi.ts`: Login bei Shopware (Password Grant, Client `administration`), Token-Refresh, Aufrufe als angemeldeter Benutzer. Tokens nur im versiegelten httpOnly-Cookie (`server/utils/session.ts`).
- `server/utils/salesChannel.ts`: Filialen (Sales Channels) und die gewählte Filiale. Jede Anfrage nennt die Filiale, die auf der Seite steht; ist inzwischen eine andere aktiv (zweites Fenster), wird nichts gespeichert und die Seite fragt nach.
- `server/utils/dishes.ts`, `server/utils/sections.ts`: Übersetzung Gericht/Abschnitt ↔ Shopware (Produkt, Eigenschaften, Varianten, Cross-Selling, Custom Fields, Tags, SEO-URLs), Speichern als ein Sync-Request.
- `server/api/*`: die Gastro-API, Zod-validiert. Typen in `shared/types/backoffice.ts`.
- `app/`: SPA (`ssr: false`), shadcn-vue (Stil Mira, reka-ui, lucide, touch-groß auf Handy/Tablet, Dark Mode) mit Tailwind v4 im ShopBite-CI (`docs/ci.md`); Komponenten in `app/components/ui`.

## PoC-Ergebnis (2026-10-10, Shopware aus dem Quickstart)

Stand von damals. Seitdem gilt zum Beispiel die Lieferzeit pro Versandart statt pro Filiale (siehe „Aufbau“).

Geprüft mit eingeschränkten Benutzern (Rechte in `docs/notes/management-privileges.json` und `personal-privileges.json`, kein Admin):

| Ablauf | Ergebnis |
|---|---|
| Login mit Shopware-Benutzer, falsches Passwort abgewiesen, ohne Login 401 | ✔ |
| Zwei Filialen (Sales Channels): Bestellungen beider mit Etikett, Filialwechsel, fremde Channel-ID abgewiesen | ✔ |
| Lieferzeit pro Filiale getrennt gespeichert | ✔ |
| Bestellungen von heute, Fertig/Stornieren ("Fertig" aus "neu" lehnt Shopware ab), Bestellannahme pausieren | ✔ |
| Gericht komplett speichern in einem Request (0,2 s): Name, Preis, neue Zutat, neue Eigenschaftsgruppe "Küche", vegan, Tags, Suchwörter, Gewicht, Upselling, SEO, zweite Extras-Liste, Varianten Größe × Teig = 6 Kinder mit richtigen Preisen | ✔ |
| Store API zeigt alles sofort (6 Varianten, Badges, Upselling, Meta-Titel, Extras) | ✔ |
| Entfernen: Variantengruppe, Extras-Liste, Tags, Diät, Zutaten verschwinden; bestehende Varianten behalten ID und Nummer | ✔ |
| Abschnitt anlegen (Shopware erzeugt die SEO-URL), verschieben, ausblenden, umbenennen, eigener SEO-Pfad; alter Pfad leitet in der Storefront mit 301 weiter; Pfad einer anderen Seite wird abgelehnt | ✔ |
| Öffnungszeiten der Woche in einer Transaktion speichern, nur geänderte Zeiten | ✔ |
| Personal: nur Heute; Speisekarte, Öffnungszeiten und Gericht-Änderung 403; Bestellannahme und Lieferzeit der eigenen Filiale speicherbar | ✔ |
| Filialbindung: Personal sieht nur Bestellungen der eigenen Filiale, fremde Bestellung stornieren 404, Wechsel in fremde Filiale 404, ohne Zuordnung kein Login | ✔ |
| Passwortänderung in Shopware beendet die Backoffice-Sitzung beim nächsten Refresh | ✔ |
| Echte Karte eines Restaurants (22 Abschnitte inkl. Unterabschnitte, 174 Gerichte, 216 Varianten, 38 Extras-Listen): alle 140 Gerichte der Karte laden und unverändert speichern, Shopware danach identisch | ✔ |
| Varianten ohne Konfigurator-Einstellungen (in der Administration bearbeitet): Editor zeigt sie, Speichern behält alle Kinder und ergänzt die Einstellungen | ✔ |
| Allergene (Weizen, Milch, Sellerie) und Zusatzstoff speichern: Store API zeigt sie mit Kürzel und Reihenfolge, "Angaben geprüft" erscheint in der Speisekarte; Zurücksetzen ergibt das Original | ✔ |
| Direktzugriff mit dem Gastro-Token auf `user`, `customer`, `integration`, `plugin`, `promotion` | 403 ✔ |

Erkenntnisse für den Plan:

1. OAuth-Parameter heißt `scope`, nicht `scopes` (wird sonst ignoriert).
2. Rollen und Benutzer anlegen braucht ein Token mit Scope `user-verified` → Benutzerverwaltung bleibt beim Plugin/CLI.
3. Einstellungen speichern braucht `system_config:create/update/delete` (gesamte Systemkonfiguration) → gelöst: eigene Plugin-Route mit Recht `shopbite_settings:*` (shopware-plugin#34).
4. Die Storefront cacht Produkte, Listings und Kategorien 24 h → gelöst: Purge-Route der Storefront (storefront#484, backoffice#4).
5. Shopware-Benutzer und Eigenschaftsgruppen sind instanzweit → eine Instanz pro Restaurant, Filialen als Sales Channels.
6. Upsert fügt Zuordnungen (Kategorien, Eigenschaften, Tags) nur hinzu; entfernte müssen explizit in den Mapping-Tabellen gelöscht werden.
7. Personal braucht für Bestellannahme und Lieferzeit auch `system_config:delete` (Shopware löscht beim Speichern leere Werte) → entfällt mit der Plugin-Route.
8. Shopware kennt keine Bindung von Benutzern an Sales Channels; das Backoffice erzwingt sie, Shopware Administration und Admin API müssen deshalb von außen gesperrt sein.
9. Echte Daten finden, was Demodaten verbergen: Varianten ohne Konfigurator-Einstellungen wurden beim Speichern gelöscht, unveränderte Gerichte bekamen Standardwerte geschrieben, Variantenpreise den Steuersatz des Gerichts. Speichern schreibt jetzt nur, was sich ändert.
10. Extras kommen in echten Karten als Product Stream vor (eine Liste für 38 Gerichte), der Editor kannte nur feste Listen → gelöst: Extras-Gruppen (backoffice#11).
11. Das lokale Storefront-Image war vom 30.09. und kannte die 301-Weiterleitung alter SEO-Pfade (06.10.) noch nicht; `docker compose pull storefront` behebt das.
