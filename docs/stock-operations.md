# Inventur, Chargen und Prüfungen

Die drei Seiten stehen in der Web-App unter **Inventar** und auf der Bestandsseite eines Artikels. Die Suche unterstützt Kennungen, Barcodes und die Kamera. Mit Exportrecht stehen CSV-Dateien und eine Druckansicht zur Verfügung. Im Druckdialog lässt sich der Bericht als PDF speichern.

## iOS und Android

Öffne in der Inventarliste das Menü für Vorgänge. Alternativ findest du die drei Module unter **Mehr** und beim Artikel. Vom Artikel aus sind Chargen und Prüfpläne auf diesen Eintrag eingegrenzt. Für eine neue Stichprobe ist er schon ausgewählt. Die Liste der Inventuren bleibt organisationsweit, damit das Team dieselbe Zählung öffnen kann.

- Über das Scannersymbol in der Suche kannst du QR-Codes, Barcodes und Artikelkennungen einlesen. Wähle die passende Position und prüfe Lagerplatz und Charge vor dem Speichern.
- Beim gemeinsamen Zählen aktualisiert sich die geöffnete Inventur ungefähr alle zwölf Sekunden. Bei einem Konflikt das Formular schließen, die Position prüfen und bei Bedarf neu zählen. Für Abruf und Buchungen ist eine Serververbindung erforderlich. Nach einem Verbindungsabbruch denselben Vorgang im geöffneten Formular unverändert wiederholen.
- Öffne eine Inventur, Charge oder einen Prüfplan für den vollständigen Bericht. CSV und PDF lassen sich auf iOS über das Teilen-Menü sichern und auf Android über die Dateiauswahl speichern.
- Für den CSV-Import eine Vorlage auswählen und eine UTF-8-Datei mit maximal 2 MB öffnen. Die App sendet die Datei an `POST /api/v1/stock/maintenance/import-preview`. Der Server prüft die Kennungen und liefert die zu importierenden Datensätze zurück. Erst nach Bestätigung der Anzahl und möglicher Sperren bucht die App den Import. Dafür wird die aktuelle Serverversion benötigt.

## Inventur

1. **Neue Inventur** wählen. Eine Vollinventur erfasst aktive Einträge, eine Stichprobe die ausgewählten Artikel und die Zykluszählung die fälligen Inventurzyklen. Bei Bedarf einen Lagerplatz eingrenzen.
2. Wahlweise die Blindzählung aktivieren und Mitglieder über ihre E-Mail-Adressen eingrenzen. Ohne Einschränkung können alle mit den entsprechenden Rechten mitarbeiten. Die erstellende Person leitet die Inventur.
3. Das Team öffnet denselben Vorgang. Die Positionen trennen Lagerplätze, Chargen und Restbestand ohne Charge. Bei einer Blindzählung bleibt das Soll im Zähldialog verborgen. Die Leitung sieht es nach dem Speichern der Position. Der Modus ändert keine allgemeinen Bestandsrechte.
4. Eine Position wird einmal gezählt. Parallele Eingaben für dieselbe Version lösen einen Konflikt aus. Für eine Korrektur startet die Leitung **Neu zählen**. Dabei werden vorherige Eingabe und Freigabe zurückgesetzt und der aktuelle Sollbestand übernommen.
5. Die Toleranz gilt in Stück und Prozent. Bei 100 Stück, 2 Stück Toleranz und 1 % Toleranz müssen 102 Stück freigegeben werden. Bei einem Soll von null muss jede Abweichung geprüft werden. Serialisierte Geräte werden nach verfügbaren Exemplaren gezählt. Abweichungen vor dem Abschluss am Einzelgerät berichtigen und die Position neu zählen.
6. **Abschließen & buchen** gleicht alle Positionen in einer Transaktion ab. Ein geänderter Sollbestand verhindert den Abschluss. Die Leitung kann den Vorgang auch pausieren oder ohne Buchungen abbrechen. Die Positionen werden beim Start festgelegt. Für später neu hinzugekommene Artikel, Orte oder Chargen ist eine weitere Zählung erforderlich.

## Chargen

- **Wareneingang** erhöht den Artikelbestand. **Altbestand zuordnen** ordnet eine bereits gebuchte Menge am selben Lagerplatz einer Charge zu. Das eignet sich auch für Wareneingänge aus dem Einkauf.
- Eine Chargennummer ist pro Artikel eindeutig. Jede Charge kann auf mehrere Lagerplätze verteilt werden. Ausgabe, Umlagerung und Ausschuss immer in **Chargen** buchen. Die reguläre Bestandsbuchung kann weiterhin Mengen ohne Chargenzuordnung verbrauchen. Eine Zuordnung lässt sich mit Begründung aufheben.
- Die Liste sortiert nach Ablaufdatum. Die Entscheidung über die entnommene Charge trifft das Team. Eine abgelaufene Charge erfordert in der Oberfläche eine Bestätigung. Bei einem Rückruf nach der Nummer suchen, dann die Bestände je Lagerplatz und alle Ausgaben mit Empfänger oder Projekt prüfen. Die Empfängerangabe ist Freitext.
- Chargen unterstützen Mengenbestand. Für einzelne Seriennummern bleibt die Exemplarverwaltung zuständig. Der Chargenwert verwendet den Chargenpreis. Für das allgemeine Kostenjournal gelten weiterhin die bestehenden Kostenregeln.

## Wartung und Prüfungen

Eine Vorlage enthält die Checkliste und das Intervall in Tagen. Ein optionaler zusätzlicher Zähler kann Betriebsstunden, Kilometer oder Zyklen abbilden. Bei **Prüfung planen** ein Gerät oder ein einzelnes serialisiertes Exemplar wählen. Der frühere der beiden Grenzwerte bestimmt die Fälligkeit. Zählerstände werden manuell erfasst. **Meine Aufgaben** verwendet die E-Mail-Adresse des angemeldeten Benutzers.

Ein Mangel eröffnet einen Reparaturvorgang mit Zuständigkeit am Prüfplan. Er blockiert die Ausgabe des Exemplars, bei Mengenbestand des gesamten betreffenden Artikels. Reparatur mit Notiz dokumentieren und Nachprüfung durchführen. Erst eine bestandene Prüfung beendet die Sperre dieses Plans und setzt die Fristen ab Durchführung neu. Ein weiterer offener Mangel aus einem anderen Plan blockiert die Ausgabe weiterhin.

Die bestehenden Benachrichtigungseinstellungen für Ablaufdatum und Wartung berücksichtigen auch Chargen mit Restbestand sowie aktive Prüfpläne. Dafür muss der Benachrichtigungsdienst laufen.

### Prüfdateien importieren

Eine Vorlage wählen und den letzten Prüfnachweis je Gerät für neue Pläne als UTF-8-CSV importieren. Auch exportierte DGUV-Prüfdaten können nach Zuordnung der Spalten verwendet werden. Proprietäre Messgerätedateien müssen vorher in CSV umgewandelt werden. Unterstützt werden bis zu 500 Zeilen pro Datei, getrennt durch Semikolon, Komma oder Tabulator. Ein unbekannter oder mehrdeutiger Artikel und ein bereits aktiver Plan derselben Vorlage verhindern den gesamten Import.

```csv
Kennung;Prüfdatum;Ergebnis;Zählerstand;Bemerkung
TOOL-0042;21.03.2026;bestanden;250;Sichtprüfung und Messung
UNIT-009;21.03.2026;nicht bestanden;110;Schalter defekt
```

Die Kennung bezeichnet bei Mengenbestand SKU, Barcode, Seriennummer oder Artikel-UUID und bei Einzelgeräten den Exemplarcode. Datumswerte und Prüftage beziehen sich auf UTC.

## Betrieb und API

Vor dem Einsatz `npm run db:migrate` ausführen. Migration `0092_stock_operations.sql` legt Tabellen, eine Sicht für Chargenbestände und Datenbankprüfungen für Buchungen an. Bestehende Mengen bleiben ohne Chargenzuordnung.

| Endpunkt unter `/api/v1` | Lesen zusätzlich zu `inventory.read` | Ändern zusätzlich zum Leserecht |
| --- | --- | --- |
| `/stock/stocktakes` | `counts.read` und `inventory.location.read` | `counts.manage` |
| `/stock/lots` | `stock.read` und `inventory.location.read` | `stock.manage` |
| `/stock/maintenance` | `stock.read` | `stock.manage` |

`GET` lädt die Übersicht, `GET ?id=<UUID>` zusätzlich die Positionen, Bewegungen oder das Logbuch. `POST` erwartet JSON und einen eindeutigen UUID-Header `Idempotency-Key`. Bei unklarer Antwort denselben Vorgang mit demselben Schlüssel wiederholen. Versionskonflikte liefern HTTP 409. Preise und Kosten benötigen `inventory.price.read`, die Exportaktionen in der Web-App `inventory.export`. Die vollständigen Befehle stehen in der [OpenAPI-Spezifikation](../public/openapi.yaml).

`npm run test:stock-operations` prüft die Regeln und den CSV-Import. Mit `TEST_DATABASE_URL` für eine migrierte, isolierte Testdatenbank laufen zusätzlich die PostgreSQL-Integrationstests.
