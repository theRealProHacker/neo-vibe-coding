# 🦁 Hide & Seek — Online-Multiplayer

Ein **Zoowärter** (Sucher) jagt bis zu **15 Tiere** (Verstecker) über eine
gewählte Map. Überlebst du als Tier 10 Minuten, bekommst du **10 Münzen**.

## Spielregeln

- **1 Zoowärter**, bis zu **15 Tiere** pro Runde.
- Vor der Runde wird über die **Map abgestimmt** (Zoo / Dschungel / Wüste).
- Jedes Tier verwandelt sich in ein **zufälliges Tier** 🦊🐼🐰 …
- Der Wärter hat eine **Waffe**. Ein Treffer = das Tier ist **raus** und landet
  wieder in der Lobby.
- Am Rundenstart ist der Wärter **20 s eingefroren** — die Tiere verstecken sich.
- Eine Runde dauert **10 Minuten**. Wer überlebt, bekommt **10 🪙**.
- Der Wärter sieht Tiere nur in **Sichtweite mit freier Sichtlinie** — hinter
  Mauern/Büschen bist du unsichtbar.

## Starten

```bash
cd hide-and-seek
npm install      # installiert die 'ws'-Bibliothek
npm start        # startet den Server auf http://localhost:3000
```

Dann `http://localhost:3000` öffnen. Zum Testen die Seite in **mehreren Tabs**
oder auf mehreren Geräten im selben Netzwerk öffnen (mind. 2 Spieler). Der
**Host** (👑, der erste Spieler) startet die Runde.

Anderer Port: `PORT=8080 npm start`.

## Steuerung

| Aktion   | Desktop                          | Touch                        |
|----------|----------------------------------|------------------------------|
| Bewegen  | `W A S D` oder Pfeiltasten       | Joystick (linke Hälfte)      |
| Zielen   | Maus (nur Wärter)                | Laufrichtung                 |
| Schießen | Linksklick oder `Leertaste`      | 🔫-Knopf                     |

## Technik

- **Server** (`server.js`): autoritativ, Node.js + `ws`. Hält Lobby,
  Abstimmung, Bewegung, Sichtprüfung (Line-of-Sight), Trefferberechnung
  (Raycast) und Rundentimer. Läuft mit 20 Hz.
- **Client** (`public/index.html`): eine Datei, Canvas-Rendering, sendet nur
  Eingaben. Bekommt vom Server nur, was die eigene Rolle sehen darf
  (Nebel des Krieges für den Sucher).
- Münzen bleiben pro Spieler erhalten, solange der Server läuft
  (im Speicher, per Browser-`pid`).

## Ideen für später

- Eigene Server-„Räume" (mehrere Runden parallel) statt einer globalen Lobby.
- Belohnung/Statistik auch für den Wärter (z. B. pro Fang).
- Statische Deko-Tiere als Tarnung (Prop-Hunt-Stil).
- Dauerhafte Speicherung der Münzen (Datenbank).
- Mehr Maps und mehr Tiere.
