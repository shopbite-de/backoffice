# ShopBite CI

Stand 2026-10-11. Gilt für die Oberflächen von ShopBite selbst: Homepage, Doku, Backoffice. **Nicht** für die Shops der Restaurants: Die Storefront trägt die Marke des Restaurants (Presets Trattoria, Grill, Asia).

Quelle ist die Website shopbite.de (Farben, Schrift, Logos). Ändert sich dort etwas, wird diese Datei angepasst.

## Logo

| Datei | Einsatz |
|---|---|
| `public/brand/shopbite-logo.svg` | auf hellem Grund ("Shop" in `#3d3d3d`, Funke und Bindung in `#ff5b00`) |
| `public/brand/shopbite-logo-white.svg` | auf dunklem Grund |
| `public/favicon.ico` | Favicon (Funke) |

Das Logo nie umfärben, verzerren oder mit Schatten versehen. Mindesthöhe 24 px, Schutzraum rundherum mindestens die Höhe des Funkens. Alt-Text "ShopBite".

Im Backoffice steht das Logo klein über dem Namen des Restaurants: Das Restaurant ist die Hauptsache, ShopBite der Absender.

## Farben

| Token | Wert | Einsatz | Kontrast |
|---|---|---|---|
| Markenorange | `#ff5b00` | Logo, Flächen und Grafiken ohne Text, Dark Mode Primär | 3,1:1 auf Weiß, nur für große Elemente |
| `--primary` | `#cc4800` | Buttons, aktive Schalter, Fokusrahmen, Links | 4,67:1 mit weißer Schrift |
| `--accent` / `--accent-foreground` | `#fff0e6` / `#a33a00` | aktive Navigation, zarte Hervorhebung | 5,96:1 |
| `--foreground` | `#3d3d3d` | Text (Logo-Grau) | 10,4:1 auf `#fafafa` |
| `--muted-foreground` | `#5c5c5c` | Nebentext | 6,4:1 auf `#fafafa` |
| `--background` / `--card` | `#fafafa` / `#ffffff` | Seite / Karten | |
| `--border` / `--input` | `#e5e5e5` / `#8a8a8a` | Trennlinien / Rahmen von Eingabefeldern | Eingaben 3,45:1 (WCAG 1.4.11) |
| `--warning` / `--warning-foreground` / `--warning-border` | `#fef9c3` / `#713f12` / `#ca8a04` | Hinweise (pausiert, Allergene fehlen), bewusst Gelb statt Orange | 8,1:1 |
| `--destructive` | `#b91c1c` | Stornieren, Fehler | 6,5:1 |
| `--success` | `#15803d` | "Gespeichert" direkt an der Änderung (`SaveStatus`) | 5,0:1 |
| `--go` / `--go-foreground` | `#15803d` / `#ffffff` | der eine Knopf, der jetzt dran ist („Sind da“) | 5,0:1 |
| `--booked` / `--booked-line` | `#ffeedf` / `#d2691e` | Balken und Karten im Zeitplan: reserviert, dazu immer ein Wort oder Symbol | Text 9,6:1, Rahmen 3,6:1 |
| `--seated` / `--seated-line` | `#e2f4e8` / `#2c8a51` | Balken und Karten im Zeitplan: Gäste sind da, dazu immer ein Wort oder Symbol | Text 9,5:1, Rahmen 4,3:1 |
| `--seated-foreground` | `#166534` | Schrift auf `--seated` („Zusagen“ in der Liste der Anfragen) | 6,2:1 |
| `--late` / `--late-line` / `--late-foreground` | `#fde4e2` / `#c8322b` / `#9f1f19` | Balken und Karten im Zeitplan: überfällig, dazu immer ein Wort oder Symbol | Text 9,0:1, Rahmen 5,3:1, Schrift 6,5:1 |
| `--closed-line` | `#e2e2e2` | Streifen im Zeitplan: geschlossen, dazu das Wort in der Legende (neben einem Formular gibt es keine) und über den Uhrzeiten, wo die Zeit etwa 24 px breit oder breiter ist | bewusst leise, Text darauf 8,4:1 |
| `--segment` / `--segment-on` / `--chip-line` | `#ececec` / `#ffffff` / `#cfcfcf` | Umschalter und Auswahlknöpfe (`SegmentedChoice`, `chip`) | Text auf Umschalter 5,7:1 |

Grautöne sind neutral (kein Blau- oder Braunstich), wie `neutral` in der Homepage.

### Dark Mode

Folgt der Einstellung des Geräts, umschaltbar (wie Gerät, Hell, Dunkel), gespeichert pro Gerät.

| Token | Wert | Kontrast |
|---|---|---|
| `--background` / `--card` / `--muted` | `#141414` / `#1e1e1e` / `#262626` | |
| `--foreground` / `--muted-foreground` | `#ededed` / `#a3a3a3` | 14,2:1 / 6,6:1 auf Karten |
| `--primary` | `#ff5b00` (Markenorange), Schrift darauf `#141414` | 5,4:1 auf Karten, 5,9:1 Schrift auf Orange |
| `--accent` / `--accent-foreground` | `#3a2010` / `#ffb07a` | 8,4:1 |
| `--input` | `#737373` | 3,5:1 |
| `--warning` / `--warning-foreground` / `--warning-border` | `#3b2f07` / `#fde68a` / `#a16207` | 10,6:1 |
| `--destructive` | `#fca5a5` | 8,8:1 auf Karten, 6,2:1 auf dem Grund umrandeter Knöpfe |
| `--success` | `#4ade80` | 9,6:1 |
| `--go` / `--go-foreground` | `#1f7a45` / `#ffffff` (gedämpft, damit er im dunklen Raum nicht blendet) | 5,3:1 |
| `--booked` / `--booked-line` | `#40291a` / `#d98142` | Text 11,6:1, Rahmen 5,7:1 |
| `--seated` / `--seated-line` | `#17331f` / `#4fae75` | Text 11,7:1, Rahmen 6,1:1 |
| `--seated-foreground` | `#4ade80` | 7,9:1 |
| `--late` / `--late-line` / `--late-foreground` | `#4a1d1c` / `#e8645c` / `#ffa49d` | Text 12,1:1, Rahmen 5,1:1, Schrift 7,4:1 |
| `--closed-line` | `#383838` | Text darauf 10,0:1 |
| `--segment` / `--segment-on` / `--chip-line` | `#333333` / `#5a5a5a` / `#4d4d4d` | Text auf Umschalter 5,0:1 |

Logo im Dunkeln: `shopbite-logo-white.svg`.

## Schrift

**Public Sans**, im Backoffice selbst gehostet (`@fontsource-variable/public-sans`, kein Google Fonts). Gewichte 400, 500, 600. Seitentext 16 px, Komponenten mit Maus 12 px (Mira), auf Touch-Geräten Eingabefelder 16 px (sonst zoomt iOS beim Antippen).

## Formen und Bedienung

- Komponenten im shadcn-Stil **Mira** ("kompakt, für dichte Oberflächen"): mit Maus dicht (Buttons und Felder 28 px, Schrift 12 px).
- **Touch (Handy, Tablet) automatisch größer** über `pointer-coarse`: Buttons und Felder 44 px, Felder mit 16 px Schrift (kein Zoom unter iOS), größere Checkboxen, Radios und Schalter.
- **Reservierungen** immer in Touch-Größe, auch mit Maus: Sie werden im Stehen am Tablet bedient (`size="touch"`, 44 px und mehr).
- Radius 10 px (`--radius`), Karten mit 1 px Rahmen statt Schatten.
- Fokus immer sichtbar: 2 px Rahmen in `--primary` mit 2 px Abstand.
- Icons: Lucide, Linienstärke Standard, immer mit Text oder `sr-only`-Beschriftung.
- Bewegung nur zur Orientierung, `prefers-reduced-motion` respektieren.

## Sprache

- Deutsch, im Backoffice "Sie".
- Klar und freundlich, Gastro-Begriffe statt Technik ("Gericht", "Abschnitt", "Bestellannahme", nicht "Produkt", "Kategorie", "Sales Channel").
- Keine Gedankenstriche als Satzverbinder, stattdessen Komma, Punkt oder Doppelpunkt.
- Ehrlich über die Reichweite: ShopBite ist ein Bestellsystem, kein Marktplatz.
