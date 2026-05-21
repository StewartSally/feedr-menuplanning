# Feedr menuplanning

Kleine web-app die de Feedr menuplanning live uit de Google Sheet leest en de items voor de gekozen dag toont.

## Starten

```bash
npm start
```

Open daarna:

```text
http://localhost:4173/feedr-menuplanning
```

De app gebruikt standaard deze Sheet:

```text
1lOipZMcQ_gp6IeprBFsFDhxk4u1eN-En
```

De server downloadt de Sheet als workbook, leest alle tabbladen en zoekt daarin de menuplanning voor de huidige datum in `Europe/Amsterdam`. De frontend ververst automatisch rond middernacht en haalt daarnaast periodiek opnieuw data op.

## Configuratie

```bash
PORT=4173 npm start
SPREADSHEET_ID=... npm start
MENU_TIME_ZONE=Europe/Amsterdam npm start
```

Voor lokale testdata:

```bash
MENU_DATA_FILE=fixtures/sample-menu.csv npm start
```
