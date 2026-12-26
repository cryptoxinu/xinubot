/**
 * Words that stand at a place for a signature and name nobody, in the four languages of the forms that people get. A text
 * with one of them is no name, so it is never sure that somebody has signed with it (R-548).
 */
const list = (all: string): string[] => all.trim().split(/\s+/);

/** What has become of a signature, or what is to become of it. */
const STATE = list(`
  pending required requested requires needed missing outstanding open awaiting awaited waiting overdue due expected
  yes no not none nothing nil na n/a ok okay done given received obtained collected complete completed incomplete
  follow follows following attached enclosed see above below overleaf reverse file filed supported unsupported verified
  unverified valid invalid validated confirmed unconfirmed accepted approved rejected declined refused waived exempt
  optional mandatory applicable available unavailable unknown unclear illegible missed signed unsigned initialed
  initialled notarized witnessed scanned printed typed electronic electronically digital digitally handwritten wet
  original originals copy copies sent submitted returned recorded stored provided used unused void voided expired
  cancelled canceled revoked draft final sample specimen placeholder test blank empty here there later soon
  tomorrow today tbd tba tbc yet still only same ditto idem various several both all each every any either neither
  ausstehend offen fehlt fehlend fehlende erforderlich notwendig benötigt nötig verlangt gewünscht angefordert ja nein
  nicht kein keine keiner folgt folgen folgend nachgereicht nachreichen nachzureichen eingereicht siehe anlage anlagen
  anhang beilage beigefügt beiliegend liegt vor vorhanden vorliegend entfällt entfallen erledigt erteilt erfolgt erhalten
  eingegangen geprüft ungeprüft bestätigt unbestätigt gültig ungültig genehmigt abgelehnt freigegeben unterschrieben
  unterzeichnet unleserlich elektronisch handschriftlich original kopie entwurf leer oben unten umseitig
  rückseite hier dort später bald morgen heute noch wird wurde werden beide beider alle jeder
  pendiente pendientes requerido requerida obligatorio obligatoria necesario necesaria falta faltante faltan sí si
  ninguno ninguna nada recibido recibida entregado entregada enviado enviada adjunto adjunta anexo anexos ver véase
  aprobado aprobada rechazado rechazada verificado verificada válido válida inválido vencido completo completa
  incompleto firmado firmada original aquí abajo arriba mañana hoy ambos ambas todos todas cada próximamente seguirá
  attente requis requise obligatoire nécessaire manquant manquante manque oui non aucun aucune néant reçu reçue
  envoyé envoyée joint jointe ci-joint annexe voir approuvé approuvée refusé refusée vérifié vérifiée valide invalide
  complet complète incomplet signé signée ici demain suivre suivra ultérieurement bientôt deux tous toutes chaque
  apposée apposer
  coming arriving shortly asap urgent progress process processing processed review reviewed reviewing sign signing mail
  post courier hard soft rubber stamped captured docusign adobe hellosign authority authorization authorisation partially
  partly fully executed execution counterpart counterparts held escrow hold stop skip ignore tick check checked cross mark
  legible visible invisible hidden shown displayed matches match mismatch genuine forged false true fake real bad wrong
  correct incorrect
  kommt kommen später separat gesondert zeitnah vorab mündlich schriftlich bekannt unbekannt akten geklärt klärung
  abwarten erwartet vollständig unvollständig teilweise hinterlegt eingeholt einholen angefragt versendet verschickt
  gesendet eingescannt gescannt gedruckt vorgesehen geplant freigabe prüfung bearbeitung leserlich nachgetragen
  pronto próximo revisión revisar proceso trámite tramitación completar sigue llegará esperando espera esperado correcto
  incorrecto manuscrita manuscrito escaneada escaneado impresa impreso
  cours traitement vérification relecture prochainement manuscrite scannée imprimée illisible correcte venir attendue`);
/** What belongs at such a place, who somebody is and not what their name is, and what a caption asks for. */
const LABEL = list(`
  name names surname forename title position capacity office role function date dated day time place city town address
  street phone telephone mobile fax email e-mail mail website number no. nr id reference ref page pages section clause
  item total amount price sum value note notes remark remarks comment comments signature signatures signatory
  signatories signer signers initial initials seal stamp witness witnesses applicant applicants employee employees
  employer owner owners buyer buyers purchaser seller sellers vendor tenant tenants landlord landlords lessee lessor
  licensee licensor client clients customer customers taxpayer spouse parent parents guardian representative
  representatives agent agents attorney notary trustee executor director directors manager managers officer officers
  president secretary treasurer chairman chairwoman chairperson chair partner partners member members holder supplier
  contractor subcontractor consultant preparer designee authorized authorised person persons party parties company
  companies firm corporation department team staff management board council committee administration administrator
  supervisor inspector engineer architect doctor physician nurse patient student teacher parent/guardian landlady
  names ort straße strasse telefon mobil datum tag uhrzeit nummer betrag summe preis seite abschnitt bemerkung
  bemerkungen anmerkung unterschrift unterschriften unterzeichner unterzeichnende stempel siegel zeuge zeugin zeugen
  antragsteller antragstellerin arbeitnehmer arbeitnehmerin arbeitgeber arbeitgeberin mieter mieterin vermieter
  vermieterin käufer käuferin verkäufer verkäuferin kunde kundin kunden auftraggeber auftragnehmer vertreter vertreterin
  gesetzlicher gesetzliche gesetzlich bevollmächtigter bevollmächtigte prokurist prokura vorstand geschäftsführer
  geschäftsführerin geschäftsführung geschäftsleitung inhaber inhaberin notar notarin leiter leiterin abteilung firma
  gesellschaft vertragspartner erziehungsberechtigte erziehungsberechtigter eltern elternteil verwaltung verwalter
  nombre nombres apellido apellidos fecha lugar ciudad dirección calle teléfono correo número importe página firma
  firmas firmante sello testigo testigos solicitante empleado empleada empleador arrendador arrendataria arrendatario
  inquilino inquilina propietario propietaria comprador compradora vendedor vendedora cliente clientes representante
  apoderado gerente administrador empresa sociedad parte partes padre madre tutor
  nom prénom lieu ville adresse téléphone courriel numéro montant page paraphe cachet témoin témoins demandeur
  employé employée employeur locataire bailleur propriétaire acheteur vendeur client représentant représentante gérant
  directeur directrice société entreprise parties signataire tuteur père mère mandataire`);
/** Forms and kinds of companies, and of what else signs without being somebody. */
const FIRM = list(`
  gmbh ag kg ohg gbr ug mbh e.v. ev eg se kgaa co co. inc inc. corp corp. corporation ltd ltd. limited llc llp lp plc
  company incorporated group holding holdings partners associates brothers bros sons services service solutions systems
  industries international enterprises consulting properties property estate estates realty bank trust insurance
  foundation association society club church school university college institute hospital clinic center centre
  agency authority ministry court police embassy bureau works workshop studio studios store shop market hotel
  restaurant cafe bakery garage logistics transport transports energy media software technologies technology labs
  laboratory laboratories pharma pharmacy construction builders homes hausverwaltung bau verein verband stiftung
  genossenschaft gemeinde stadt land amt behörde ministerium gericht schule universität klinik krankenhaus versicherung
  sparkasse handel handwerk immobilien werke werkstatt gruppe söhne gebrüder dienstleistungen
  s.a. sa s.l. sl s.r.l. srl s.a.r.l. sarl sas s.a.s. eurl sociedad fundación asociación ayuntamiento ministerio banco
  seguros hermanos hijos grupo construcciones inmobiliaria société mairie ministère banque assurance assurances frères
  fils groupe`);
/** Things, places and qualities that stand in two words with large letters as a name does. */
const THING = list(`
  dish drink cocktail style look sound scent series collection edition move status page block line field box card
  pad book bank plan policy program programme project product products package bundle room suite floor house building
  apartment unit tower park garden bridge road avenue square station airport port north south east west northern
  southern eastern western upper lower central middle left right front back wing side cost costs budget invoice order
  contract contracts agreement agreements lease deed letter form forms document documents certificate license licence
  permit report statement protocol minutes annex appendix schedule exhibit amendment addendum terms conditions
  general special standard basic premium royal grand first second third last next new old big small large full half
  double single black white blue red green yellow brown grey gray gold silver ink pen pencil paper hand hands digital
  online offline internal external public private personal official legal medical financial annual monthly weekly daily
  january february march april june july august september october november december monday tuesday wednesday thursday
  friday saturday sunday spring summer autumn winter
  key keys receipt payment deposit rent insurance tax fee fees loan credit debit account balance delivery shipment
  please thank thanks thank-you dear sincerely regards yours kind best many respectfully faithfully truly congratulations
  is are was were be been being has have had will would shall should may might must can could do does did this that these
  those with without before after until since during under over between against about into onto upon through per than then
  when where which who whom whose what why how if unless because while although and or but nor so as at by for from in of
  on to up down out off a an the my your his her its our their we you they he she it i me us them
  vertrag vereinbarung anhang formular dokument urkunde bescheinigung bericht protokoll rechnung bestellung lieferung
  zahlung kaution miete wohnung haus gebäude stock raum zimmer garten nord süd ost west neu neue neuer neues alt alte
  erste erster zweite zweiter dritte dritter letzte letzter blau blaue rot schwarz weiß grün tinte kugelschreiber papier
  hand eigenhändig eigenhändige persönlich persönliche amtlich amtliche allgemeine besondere januar februar märz mai juni
  juli oktober dezember montag dienstag mittwoch donnerstag freitag samstag sonntag bitte danke grüße grüßen freundliche
  freundlichen beste besten viele hochachtungsvoll nach vor bei mit ohne für gegen durch über unter zwischen auf aus an am
  im in zu zum zur vom von der die das den dem des ein eine einer eines einem einen und oder aber ist sind war waren sein
  ihr ihre unser unsere mein meine dein deine ich wir sie er es uns muss müssen soll sollen kann können darf dürfen
  malerarbeiten arbeiten leistung leistungen angebot auftrag los lose position
  contrato acuerdo formulario documento certificado informe factura pedido entrega pago depósito alquiler casa piso
  edificio norte sur este oeste nuevo nueva viejo primera primero segunda segundo última último azul rojo negro blanco
  verde tinta papel mano enero febrero marzo abril mayo junio julio septiembre octubre noviembre diciembre lunes martes
  miércoles jueves viernes sábado domingo por favor gracias saludos atentamente cordiales con sin para según entre desde
  hasta sobre bajo que y o el la los las un una unos unas su sus mi mis tu nuestro nuestra es son está están será
  contrat accord formulaire certificat rapport facture commande livraison paiement dépôt loyer maison bâtiment nord sud
  est ouest nouveau nouvelle premier première dernier dernière bleu rouge noir blanc vert encre papier main janvier
  février mars avril juin juillet août septembre octobre novembre décembre lundi mardi mercredi jeudi vendredi samedi
  dimanche merci cordialement salutations avec sans pour selon entre depuis sur sous dans le les une des du au aux et ou
  en de del son sa ses mon ma mes votre notre leur nous vous ils elles sont était sera`);

/** Words of these lists that people are called as well. Beside another name they are one. */
const ALSO_NAMES = new Set(
  list(`brown black white green grey gray gold silver park garden bridge road page price may june april august day long
  young winter summer west bank banks field church house stone will an my do due hand mai juni juli januar abril julio
  domingo blanco verde blanc noël sommer schwarz weiß roth groß stein kunde vogt richter jung bau land stadt works good
  major minor marshall royal grand son les mars noir mario main tutor witness parker case fee drew temple frost wing
  mark per best post sellers freitag sonntag`),
);

const NO_NAME = new Set([...STATE, ...LABEL, ...FIRM, ...THING].map((w) => w.toLowerCase()));
const FIRMS = new Set(FIRM);
/**
 * Ends of words that say what is or was done, and what something is. Some names end so too, and of those nobody can be
 * sure from here either.
 */
const NO_NAME_ENDS =
  /\p{L}{2}(?<!fr|jar|mildr|fri|m|e|y)ed$|\p{L}{3}(ings?|tions?|sions?|ness|ships?|ible|ability|ungen|ung|liche|licher|iert|ierte|keit|heit|schaft|ciones)$|\p{L}{4}(ment|mente)$/iu;

const bare = (word: string): string =>
  word.toLowerCase().replaceAll(/^[^\p{L}]+|[^\p{L}.]+$|(?<=\p{L}{3})\.$/gu, '');
/**
 * What a word may be: a part of a name, one only beside another name, or none, as it says something. `ending`: it is in no
 * list and only ends as such words do.
 */
export function kindOfWord(word: string): 'name' | 'either' | 'word' | 'ending' {
  const w = bare(word);
  if (ALSO_NAMES.has(w)) return 'either';
  if (NO_NAME.has(w) || NO_NAME.has(w.replace(/\.$/, ''))) return 'word';
  return NO_NAME_ENDS.test(w) ? 'ending' : 'name';
}
/** Whether it is the name of a company, an office or a club, by what such names have in them. */
export const isFirm = (text: string): boolean => text.split(/[\s,&+]+/).some((w) => FIRMS.has(bare(w)));
