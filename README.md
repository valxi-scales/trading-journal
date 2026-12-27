# Vali Trading Journal

A local paper-trading journal with a German interface. Record a trade idea, attach charts, log partial exits and review the outcome against your own rules. A fresh installation starts empty.

## Run locally

Use Python 3.12 with time zone data. The app uses the Python standard library. From the project folder run:

```sh
python3 app.py
```

Open the loopback address printed in the terminal if the browser does not open automatically. The first port tried is 8765. Keep the terminal open and press Ctrl+C to stop the server. On macOS you can also run `sh "Journal starten.command"`.

## First session

1. Open **Trade eintragen** and record a simulated trade.
2. Review it in **Mein Journal**. Add exit details when closing the trade.
3. Use **Wissen & Regeln** to document your criteria. Compare the results in **Lernrückblick**.

## Data and privacy

- The SQLite database and attached images live under `data/`. Keep this folder, exports and backup archives private. A backup can contain the entire journal.
- Use this server on your own machine. Do not expose it to the internet.
- For local use leave `OPENAI_API_KEY` unset and omit `.env.local`. Optional remote reviews can transmit notes, trade details, rules, summaries and screenshots to OpenAI and incur API charges. The experimental remote workflow requires compatible API access and has only been tested with simulated responses in this distribution.
- Public copies include a generic glossary and coaching instructions. No personal chart collection is bundled. Review files manually before uploading, including any edits to the coaching instructions.

## Development

Run `python3 -m unittest -v` from the repository root. Tests use temporary storage and simulated agent responses. The interface is served from `static/`. Keep the folder structure intact.

## License

MIT. See LICENSE in the repository.
