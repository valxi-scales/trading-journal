"""Deterministic journal support. Never presented as AI or chart recognition."""
import re


LESSONS = [
    (r"sweep|liquidit|liquidity", "Liquidity Sweep", "Dokumentiere das vorher markierte Hoch oder Tief, die Überschreitung und die anschließende Reaktion. Eine Berührung allein bestätigt keinen Sweep-Entry. Halte Level, Zeiteinheit und die vor deinem Entry vorhandene Bestätigung fest."),
    (r"\bbos\b|struktur|structure", "Break of Structure", "In der hinterlegten TJR-Grundlage zählt ein abgeschlossener Kerzenschluss jenseits des gewählten Swings. Ein Docht allein reicht dafür nicht. Benenne den Swing, seine Zeiteinheit und die Break-Kerze. Eine erst nach deinem Entry geschlossene Kerze bestätigt den früheren Entry nicht nachträglich."),
    (r"\beq\b|equilibrium|premium|discount", "Equilibrium", "EQ ist die Mitte deiner festgelegten Spanne: (Hoch + Tief) / 2. Darüber liegt relativ zu dieser Range Premium, darunter Discount. Beide Endpunkte müssen beim Entry bereits bekannt sein. EQ allein bestätigt keine Umkehr."),
    (r"\bfvg\b|fair value|gap", "Fair Value Gap", "Prüfe drei aufeinanderfolgende, abgeschlossene Kerzen. Bullisch: Tief der dritten Kerze > Hoch der ersten. Bärisch: Hoch der dritten < Tief der ersten. Die Dochtgrenzen bestimmen die Zone. Eine große mittlere Kerze allein belegt kein FVG."),
    (r"\bob\b|order.?block|orderr", "Order Block", "Die hinterlegte TJR-Grundlage verknüpft die relevante Ursprungsbewegung mit Sweep und anschließendem Strukturbruch. Eine beliebige letzte Gegenkerze ist kein ausreichender Nachweis. Dokumentiere die gesamte Bewegung und deine engere Entry-Zone getrennt; die verwendete Zeiteinheit ist entscheidend."),
    (r"confirm|bestät|bestaet|entry.?regel", "Confirmation", "Formuliere deine Bestätigung als prüfbares Ereignis mit Level, Zeiteinheit und Zeitpunkt. Entscheidend ist, was vor dem Entry vorlag. Sweep, OB, FVG und EQ sind nicht automatisch bei jedem Setup gleichzeitig Pflicht; deine dokumentierte Variante legt die Bedingungen fest."),
    (r"\bcrv\b|\brr\b|risiko|risk|\br\b|netto|kosten", "Risiko und Ergebnis", "Plan-CRV = Abstand zum Ziel / Abstand zum ursprünglichen Stop. Realisiertes R = abgeschlossenes Netto-Ergebnis / ursprüngliches Geldrisiko. Offene Gewinne sind kein abgeschlossenes Ergebnis. Unbekannte Kosten werden nicht als null behandelt; die Positionsgröße allein liefert ohne Punktwert kein Geldrisiko."),
    (r"emotion|fomo|geduld|psych|revanche", "Entscheidungen dokumentieren", "Notiere dein Gefühl vor dem Entry und die konkrete Abweichung von deinem Plan, falls es eine gab. Vergleiche regelkonforme und abweichende Entscheidungen getrennt. Aus einem einzelnen Gewinn oder Verlust lässt sich keine Ursache oder profitable Strategie ableiten."),
]


def basis_report(trade, calculated, rules):
    checks, strengths, improvements = [], [], []
    missing = list(calculated['missing'])
    rr = calculated['planned_rr']
    if rr is not None:
        checks.append({'concept': 'Plan-CRV', 'status': 'belegt', 'evidence': f"Aus Entry, ursprünglichem Stop und Ziel berechnet: {rr:g}:1. Keine Erfolgswahrscheinlichkeit."})
        strengths.append('Entry, ursprünglicher Stop und Ziel sind rechnerisch nachvollziehbar.')
    minimum = rules.get('minimum_rr')
    if minimum is not None and rr is not None:
        passes = rr >= float(minimum)
        checks.append({'concept': 'Dein Mindest-CRV', 'status': 'belegt' if passes else 'nicht erfüllt', 'evidence': f"Geplant {rr:g}:1; deine hinterlegte Grenze {float(minimum):g}:1."})
        if not passes:
            improvements.append({'title': 'Abweichung vom eigenen Mindest-CRV', 'reason': 'Das dokumentierte Plan-CRV liegt unter deiner gespeicherten Grenze.', 'exercise': 'Vergleiche beim nächsten Paper-Setup vor dem Entry das Plan-CRV mit deiner Regel und dokumentiere die Entscheidung.'})
    if not trade.get('reason'):
        missing.append('konkrete Einstiegsbegründung')
    if not trade.get('confirmation_rule') and not rules.get('entry_rule'):
        missing.append('verbindliche Entry-Regel')
    if not trade.get('images'):
        missing.append('Screenshot zum Entry')
    if calculated['original_risk'] is None:
        missing.append('ursprüngliches Geldrisiko oder Positionsgröße mit Punktwert')
    for concept in trade.get('concepts', []):
        checks.append({'concept': concept, 'status': 'unklar', 'evidence': 'Von dir ausgewählt; die lokale Basisprüfung kann Kerzen, Level und zeitliche Reihenfolge im Bild nicht prüfen.'})
    if not improvements:
        improvements.append({'title': 'Den Entscheidungszeitpunkt festhalten', 'reason': 'Ein Ergebnis oder ausgewähltes Konzept belegt noch keine Entry-Bestätigung.', 'exercise': 'Markiere im Entry-Screenshot Referenzlevel und Bestätigung und notiere, welche Kerze bereits geschlossen war.'})
    return {'summary': 'Lokale Basisprüfung: Kennzahlen und Dokumentation geprüft. Keine KI- oder Chartauswertung.', 'strengths': strengths, 'improvements': improvements[:2], 'checks': checks, 'missing': list(dict.fromkeys(missing))}


def local_answer(question, trade, calculated, rules, summary):
    """Bounded lookup of stored lessons + exact calculations, no invented reasoning."""
    normalized = question.casefold()
    sections = [f"{title}\n{text}" for pattern, title, text in LESSONS if re.search(pattern, normalized)]
    if re.search(r"journal|statistik|rückblick|rueckblick|verbesser|muster|win.?rate", normalized):
        sections.append(f"Dein Journal\n{summary['total']} erfasste Trades: {summary['planned']} geplant, {summary['open']} offen, {summary['closed']} geschlossen. Für {summary['net_known']} ist das Netto-Ergebnis bekannt. Aus dieser Übersicht allein kann ich keine wiederkehrenden Setup-Fehler oder Ursachen ableiten.")
    if not sections and trade:
        sections.append('Deine freie Frage kann ich lokal nicht inhaltlich beurteilen. Dafür ist der Modus „OpenAI-KI“ vorgesehen. Zum gewählten Trade kann ich diese gespeicherten bzw. berechneten Fakten wiedergeben:')
    if trade:
        facts = [f"{trade['symbol']} · {trade['direction']} · {'geplant' if trade['status']=='planned' else 'offen' if trade['status']=='open' else 'geschlossen'}"]
        for label, field, suffix in [('Plan-CRV', 'planned_rr', ':1'), ('Ursprüngliches Geldrisiko', 'original_risk', ' ' + trade['currency']), ('Netto-Ergebnis', 'net_pnl', ' ' + trade['currency']), ('Realisiertes R', 'realized_r', ' R')]:
            value = calculated[field]
            facts.append(label + ': ' + (f'{value:g}{suffix}' if value is not None else 'noch nicht berechenbar'))
        if calculated['missing']:
            facts.append('Fehlende Angaben: ' + ', '.join(calculated['missing']))
        sections.append('Gewählter Trade\n' + '\n'.join(facts))
    if not sections:
        sections.append('Ich kann lokal die hinterlegten Grundlagen zu Sweep, BOS, Confirmation, EQ, FVG und OB erklären sowie Journal-Kennzahlen wiedergeben. Für eine freie Frage oder eine Bildprüfung wähle „OpenAI-KI“. Eine passende Antwort auf deine konkrete Frage kann ich lokal nicht ableiten.')
    sections.append('Quelle: hinterlegte TJR-Arbeitsgrundlage und gespeicherte Journal-Daten. Lokale, regelbasierte Antwort; Bilder werden dabei nicht ausgewertet. Die genauen Quellen und Grenzen stehen unter Wissen & Regeln.')
    return '\n\n'.join(sections)
