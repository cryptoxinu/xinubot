// The same lists as in `common-words.ts` for the other languages whose dates the daemon reads: German, Spanish, French,
// Italian, Portuguese and Dutch. Shorter, with what stands most often beside something sensitive. Accents and endings are
// the tokenizer's to take off. Written for this project, not taken from a published list.

const DE = `
  alt anfang angebot anruf antwort arbeit arm auge augen auto bad bahn ball bank bauch baum bein beine berg bett bild blau
  blut brief brot bruder brust buch büro chef daten dorf druck eltern ende erste essen familie farbe fenster fest feuer film
  finger firma fisch fleisch flug frage frau freund freundin frisch fuß garten geburt gefühl geld gemüse geschäft
  geschenk gesicht gesund gewicht glas glück groß große grün gut haar hals hand haus haut heiß herz hilfe hoch hoher hohe
  holz hotel hund idee insel junge kaffee kalt karte katze katzen kind kinder kirche klein kleine knie kopf kosten kraft
  küche kuchen kunde kurs land lang lange laufen leben leicht leichte leitung licht linke linkes links liste luft
  mann markt meer mensch menschen milch mittel mund musik mutter nase natur neu neue neues nummer obst ohr ohren ort papier
  party pause person pflanze platz post preis problem probleme projekt punkt raum recht rechte rechts regen reise rest rot
  rücken ruhe sache schlaf schlecht schmerz schmerzen schnee schuh schule schulter schwach schwer schwere schwester see
  seite sohn sonne spiel sport sprache stadt stark stelle stoff straße stress strom stück suche tasche tee teil test tier
  tisch tochter ton tür typ uhr vater verein vertrag wagen wald wand warm wasser weg wein weiß welt wetter wind
  wohnung wort zahl zahn zähne zimmer zucker zug`;

const ES = `
  abuela abuelo agua aire alto alta amigo amiga amor año árbol arroz ayuda azúcar bajo baño barco barrio bien blanco boca
  boda brazo bueno buena cabeza café calle calor cama cambio camino campo cara carne carta casa centro cerca cielo cita
  ciudad cliente coche cocina color comida compra corazón corto cosa coste crédito cuello cuenta cuerpo curso dato debajo
  dedo deporte derecha derecho día diente dientes dinero dolor edad empresa escuela espalda estrés estómago estudio familia
  fiesta fin foto frío fruta fuego fuerte fuerza gato gatos gente gran grande grupo hermano hermana hija hijo hoja
  hombre hombro hora hotel hueso huevo idea iglesia isla izquierda izquierdo jardín jefe juego largo leche libro limpio
  lista lluvia lugar luz madera madre mal malo mano mañana mar marido mercado mesa mujer mundo música negocio
  negro nieve niño niña noche nombre nuevo nueva número ojo ojos oreja padre padres pan papel pared parte paz pelo pequeño
  perro persona pescado pie piel pierna piso playa poco precio pregunta presión problema problemas proyecto pueblo puerta
  punto queso rodilla rojo ropa sal salud sangre seguro semana silla sol sueño suelo té tiempo tienda tipo trabajo tren
  verde viaje vida viejo viento vino voz zapato`;

const FR = `
  aide air ami amie amour an arbre argent bain banque bas bateau beau blanc bleu bois bon bonne bouche bras bruit bureau
  café campagne carte chaise chambre chance chat chats chaud chef chemin cher cheveux chien chose ciel client clé coeur
  compte contrat corps côté cou couleur cours court cuisine dent dents dos douleur douleurs doigt droit droite eau école
  église enfant enfants entreprise épaule été étude faim famille femme fenêtre fête feu feuille fille film fils fin fleur
  force fort forte frère froid fromage fruit gauche genou gens grand grande groupe haut haute heure histoire hiver homme
  hôtel huile idée île jambe jardin jeu jeune jour journée lait langue léger légère lettre liste lit livre long longue
  lumière main maison mal maman mari marché matin mer mère métier mois monde montagne mot musique neige nez noir nom
  nombre nouveau nouvelle nuit numéro oeil oeuf offre oreille pain papa papier parc parent partie pays peau père personne
  petit petite photo pièce pied place plage plat pluie poids point poisson porte prix problème problèmes projet
  question repas repos réponse rouge route rue sac sang santé sel semaine soeur soir soleil sommeil sport stress sucre
  table temps tension terre test tête thé train travail type usine vache valeur vent ventre vert viande vie vieux ville vin
  visage voiture voix voyage vue yeux`;

const IT = `
  acqua aiuto albero alto alta amico amica amore anno aria auto bagno banca bambino bambini basso bello bene bianco bocca
  braccio buono caffè caldo camera campo cane capelli capo carne carta casa caso cena centro chiesa cibo cielo città cliente
  collo colore conto contratto corpo corsa corso cosa costo cucina cuore denaro dente denti destra destro dito dolore dolori
  donna dottore età famiglia festa figlia figlio film fine fiore foglia forte forza foto fratello freddo frutta fuoco gamba
  gatti gatto gente ginocchio giocattolo gioco giorno grande gruppo idea isola lago latte lavoro leggero letto libro lingua
  lista luce lungo luogo madre male mano mare marito mattina mattino medico mercato mese moglie mondo montagna musica
  naso negozio neve nome notte numero nuovo nuova occhi occhio olio ora orecchio padre pane parte pelle persona pesce
  peso petto piatto piccolo piede pioggia porta prezzo problema problemi progetto punto rosso sale salute sangue scarpa
  schiena scuola sedia sera sinistra sinistro sole sonno sorella spalla spiaggia sport stanza strada stress studio tavolo tè
  tempo terra testa tipo treno uomo uovo vecchio vento verde viaggio vino vita voce zucchero`;

const PT = `
  açúcar água ajuda alto alta amigo amiga amor ano ar árvore avó avô azul baixo banco banho barco barriga boca bom boa
  braço branco cabeça cabelo cadeira café calor cama caminho campo cara carne carro carta casa centro céu chá chefe chuva
  cidade cliente coisa comida compra conta contrato cor coração corpo costas crédito criança crianças curso custo dado
  dedo dente dentes dia dinheiro direita direito dor dores empresa escola estômago estudo família festa filha filho
  filme fim flor folha fogo força forte foto frio fruta gato gatos gente grande grupo homem hora hotel idade ideia igreja
  ilha irmã irmão janela jardim joelho jogo lado leite leve língua lista livro longo lugar luz madeira mãe mal mão mar
  marido manhã mercado mesa mulher mundo música nariz neve noite nome novo nova número olho olhos ombro osso ouvido
  ovo pai país pão papel parede parte paz pé peito peixe pele pequeno perna pescoço pessoa peso porta praia preço pressão
  problema problemas projeto pulmão queijo rua roupa sal sangue sapato saúde semana sol sono tempo tensão terra teste tipo
  trabalho trem verde viagem vida vinho voz`;

const NL = `
  aanbod adem antwoord arm armen auto avond bad bal bank been benen berg bed bedrijf blauw bloed bloem boek boom boot borst
  brief broer brood brug bureau buik contract dag deel deur dier ding dochter dokter dorp druk eiland eind eten familie
  feest film foto fruit gebied geld geluk gezicht gewicht gezond glas goed groen groep groot grote haar hals hand handen
  hart helft hoge hond hoofd hoog hotel huid huis hulp idee jaar jongen kaart kaas kamer kans kat katten keel kerk keuken
  kind kinderen klant klein kleine kleur knie koffie kop kosten koud kracht kunst land lang lange leer leven licht lichte
  lijst linker links long longen lucht maag man mannen markt melk mens mensen moeder mond muur muziek naam nacht nek neus
  nieuw nieuwe nummer olie oog ogen oor oren oud ouders papier park plaats plan plek prijs probleem problemen
  project punt raam rechter rechts regen reis rijst rood rug rust school schoen schouder slaap sneeuw soort spel sport stad
  stem steen sterk stoel straat stress strand stuk suiker taal tafel tand tanden test thee tijd toets tuin type uur vader
  veld verhaal vis vlees vlucht voet voeten vraag vriend vriendin vrouw warm water weer weg week wereld werk wijn wind
  winkel wit woord zaak zee zomer zon zoon zout zus zwaar zwak zwart`;

export const COMMON_MORE: readonly string[] = [DE, ES, FR, IT, PT, NL].flatMap((x) => x.trim().split(/\s+/));

/** Between the words of a value, as `FILLER` is: small words, units of time, days and months. */
export const FILLER_MORE: readonly string[] = `
  eins zwei drei vier fünf sechs sieben acht neun zehn elf zwölf zwanzig dreißig hundert halb erste zweite dritte
  frühling frühjahr sommer herbst winter stunde stunden minute minuten
  dos tres cuatro cinco seis siete ocho nueve diez once doce veinte treinta cien vez veces medio primero segundo
  primavera verano otoño invierno horas minuto minutos
  deux trois quatre cinq six sept huit neuf dix onze douze vingt trente cent fois demi premier première deuxième
  printemps été automne hiver heure heures minutes
  due tre quattro cinque sei sette otto nove dieci undici dodici venti trenta cento volta volte mezzo primo prima
  estate autunno inverno ora ore minuto minuti
  dois duas três quatro cinco sete oito dez onze doze vinte trinta cem vez vezes meio primeiro
  verão outono inverno hora horas
  twee drie vier vijf zes zeven acht negen tien elf twaalf twintig dertig honderd keer eerste tweede derde
  lente voorjaar zomer herfst uur uren minuten
  der die das den dem des ein eine einen einem einer und oder mit ohne seit bis bei beim nach vor von vom zu zum zur im am
  auf aus für um über unter ist war hat hatte wird wurde nicht kein keine jeden jede jedes täglich morgens abends nachts tag
  tage tagen woche wochen monat monate jahr jahre jahren montag dienstag mittwoch donnerstag freitag samstag sonntag januar
  februar märz mai juni juli oktober dezember
  desde hasta con sin por para sobre entre como los las una uno del cada día días semana semanas mes meses año años tiene
  tuvo fue está lunes martes miércoles jueves viernes sábado domingo enero febrero marzo abril mayo junio julio agosto
  septiembre octubre noviembre diciembre
  le la les un une des du de et ou avec sans depuis jusque chez dans sur sous pour par est a eu chaque jour jours semaine
  semaines mois an ans lundi mardi mercredi jeudi vendredi samedi dimanche janvier février mars avril juin juillet août
  septembre octobre novembre décembre
  il lo gli uno di da dal dalla in nel nella su con senza per tra fra ogni giorno giorni settimana mese mesi anno anni ha
  lunedì martedì mercoledì giovedì venerdì gennaio febbraio aprile maggio giugno luglio settembre ottobre dicembre
  os as um uma do da dos das no na nos nas com sem desde até por para cada dia dias semana mês meses ano anos tem segunda
  terça quarta quinta sexta janeiro fevereiro março maio junho julho setembro outubro dezembro
  de het een en of met zonder sinds tot bij naar van voor in op uit elke elk dag dagen week weken maand maanden jaar jaren
  heeft had is was maandag dinsdag woensdag donderdag vrijdag zaterdag zondag januari februari maart mei augustus`
  .trim()
  .split(/\s+/);
