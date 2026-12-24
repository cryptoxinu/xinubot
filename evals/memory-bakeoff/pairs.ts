/**
 * Hand-written evidence and question pairs. The first 12 of each list tune, the other 24 are held out. In PARAPHRASE
 * no content word of the question stands in the evidence; a test checks it.
 */
export type Pair = readonly [evidence: string, question: string];

export const PARAPHRASE: Pair[] = [
  ['Peanuts make my throat close up', 'Which snack is dangerous for me?'],
  ['Handed in my notice at the bank this morning', 'When did I quit my job?'],
  ['The landlord is raising the rent by 90 a month from May', 'Is my apartment getting more expensive?'],
  ['Signed Milo up for swimming on Tuesdays', "What are my son's weekly sports lessons?"],
  ['I cannot stand coriander in anything', 'Which herb should a cook leave out for me?'],
  ['Put the spare key under the blue flowerpot', 'How do I get in if I am locked out?'],
  ['Booked the window seat for the flight to Oslo', 'Where will I be sitting on the plane?'],
  ['The dentist wants to pull the upper left wisdom tooth', 'What oral surgery was suggested?'],
  ['Gran left me her violin', 'Which instrument did I inherit?'],
  ['We are expecting a girl in August', 'What is the sex of the baby?'],
  ['Switched from the gym to running along the canal', 'How do I exercise now?'],
  ['Boiler man comes on Thursday between eight and noon', 'When will the heating be repaired?'],
  // Held out from here.
  ['I get carsick unless I sit in front', 'Which place in a taxi suits me?'],
  ['The router password is on a sticker inside the fuse box', 'Where did I write down the wifi login?'],
  ['Sold the motorbike to a guy from Bremen', 'Do I still own a two-wheeler?'],
  ['My knee was operated on in 2019, the left one', 'Which joint had surgery?'],
  ['Never schedule anything before ten, I am useless at dawn', 'Am I a morning person?'],
  ['Lent the ladder to the neighbours at number 14', 'Who has borrowed my climbing gear for the roof?'],
  ['Passport runs out on 3 October', 'When do I need to renew my travel document?'],
  ['Decided to go with the walnut worktop instead of steel', 'Which kitchen counter material did I choose?'],
  ['The kids call their grandfather Bobo', "What is my father's nickname in the family?"],
  ['I stopped eating meat last January', 'Can I be served a steak?'],
  ['Left the good umbrella on the 42 bus', 'How did I lose my rain cover?'],
  [
    'Our anniversary dinner is always at the Greek place on Mill Lane',
    'Where do we celebrate our wedding every year?',
  ],
  ['Aunt Vera pays for the piano lessons', 'Who finances the music teaching?'],
  ['The hamster died while we were in Crete', 'What happened to our pet during the vacation?'],
  ['Got a parking ticket outside the opera, 60 euros', 'What fine did I receive for the car?'],
  ['I sleep on the sofa when my back acts up', 'What do I do about spinal pain at night?'],
  ['Changed the alarm code to the year we met', 'What is the new burglar system PIN based on?'],
  ['The wine club sends six bottles every quarter', 'Which subscription delivers alcohol?'],
  ['Failed the Italian exam by two points', 'How did my language test go?'],
  ['Turned down the Zurich offer because of the kids', 'Why did I refuse the position in Switzerland?'],
  ['The plumber said the pipe under the sink is lead', 'What is wrong with the water line in the kitchen?'],
  ['My brother owes me 400 since the festival', 'Which relative has a debt with me?'],
  ['I want to be buried at sea, no flowers', 'What are my funeral wishes?'],
  ['Moved the desk to the attic because of the noise', 'Where is my home office now?'],
  ['Took out a loan for the new roof, ten years', 'How did I finance the house repairs?'],
  ['The cleaner has Wednesdays off from now on', 'On which weekday does nobody tidy up?'],
  ['Cut up the credit card with the airline points', 'Which means of payment did I get rid of?'],
  ['Wear a tie for Mr Aldous, he notices', 'Which client expects formal dress?'],
  ['The twins start nursery after Easter', 'When does childcare begin?'],
  ['I hear nothing on my right side since the concert', 'What is the problem with my ear?'],
  ['Hid the Christmas presents behind the boiler', 'Where are the gifts?'],
  ['Told the choir I would skip the winter season', 'Am I singing with the group this December?'],
  ['Use the grey suitcase, the wheels of the other one are gone', 'Which luggage is broken?'],
  ['The surveyor found damp in the north wall', 'What defect does the building have?'],
  ['Promised Nadia a pony if she gets into law school', 'What reward did I offer for a university place?'],
  ['Gave up smoking on the first of March', 'Since when am I off cigarettes?'],
];

/** Notes as a phone heard them: no punctuation, wrong words, a second language behind the English. */
export const DICTATED: Pair[] = [
  [
    'ok so um the roofer he come monday not friday because of the reign and he want half before',
    'When is the roofer coming and does he want money up front?',
  ],
  [
    'note to self the car insurance have new number its with halvard now not with the old won',
    'Who is the car insurance with now?',
  ],
  [
    'i speak with the school they say leo need too bring gym shoe every wensday',
    'What does Leo need to bring to school on Wednesday?',
  ],
  [
    'the medicine for papa is to time a day after eat not before eat doctor say',
    "How should Dad's medicine be taken?",
  ],
  [
    'we agree with martin he pay the half of the fence i pay other half he send me money in june',
    'Who is paying for the fence?',
  ],
  ['buy for the boat new roap and the small anker it is broke', 'What needs replacing on the boat?'],
  [
    'the tax woman say keep all recete from the trip she need by the ten of april',
    'By when does the tax adviser need the receipts?',
  ],
  [
    'for the party we are twenty too people and three is vegetarian no pork for the family of samir',
    "What can Samir's family not eat at the party?",
  ],
  ['the code for garage is change now is the birthday of mama back words', 'What is the garage code now?'],
  [
    'tell the gardner he cut to much on the apple tree next year only little',
    'What should the gardener do differently with the apple tree?',
  ],
  ['i want sell the camera but not the lens the lens i keep for nora', 'What do I want to do with the lens?'],
  [
    'electric man say the old fuse box is not legal any more must change before we sell',
    'What did the electrician say about the fuse box?',
  ],
  // Held out from here.
  [
    'remember the hotel in lisbon was to loud next time ask for room to the garden side',
    'What should I ask for next time at the hotel in Lisbon?',
  ],
  [
    'um the bank lady her name is miss okafor she do the more gage paper direct line is on the card',
    'Who handles the mortgage at the bank?',
  ],
  [
    'i pay the piano man eighty he say come again in six month for tune it',
    'When does the piano need tuning again?',
  ],
  [
    'dont book with that air line again they loose the bag two time and no sorry',
    'Why should I avoid that airline?',
  ],
  [
    'the new nabor is call yusuf he have the key for emergensy and he feed fish',
    'Who has our emergency key?',
  ],
  [
    'so the vet say the dog she is to fat only one cup in morning no snack',
    'How much should the dog be fed?',
  ],
  [
    'my shoe size for ski boot is twenty six and half not twenty seven i try in the shop',
    'What is my ski boot size?',
  ],
  [
    'for the visa they want three foto and the letter from the work and it take five week',
    'What do I need for the visa?',
  ],
  [
    'mister lindqvist prefer we meat in his office he dont like the video call',
    'How does Mr Lindqvist like to meet?',
  ],
  [
    'the bread from the turkish baker is best but he is close on tuesday',
    'When is the Turkish baker closed?',
  ],
  [
    'write down the paint for the hall it is call winter sand number four one two mat',
    'Which paint did we use in the hall?',
  ],
  [
    'i tell elena she can have the old bike for free but she most fetch it herself',
    'What did I promise Elena?',
  ],
  [
    'the heat pump guy he offer eleven thousand with out the tank and thirteen with tank',
    'What did the heat pump cost with the tank?',
  ],
  [
    'ask the lawyer about the wall between us and the nabor who own it i think is ours',
    'What did I want to ask the lawyer?',
  ],
  [
    'mama want no big party for the seventy only family and the cake from hansen',
    'What does Mum want for her seventieth?',
  ],
  [
    'the summer house need to be empty until the fifteen of september the renter come',
    'By when does the summer house have to be empty?',
  ],
  [
    'i am aloud to work from home two day a week chef say yes but not on monday',
    'On which day can I not work from home?',
  ],
  [
    'the good fish man on the market is the won with the green tent come before nine',
    'Where on the market is the good fish seller?',
  ],
  ['samuel break his arm at foot ball six week no sport tell the coach', 'How long is Samuel out of sport?'],
  [
    'the printer need the big ink number three oh four exel black not the coler',
    'Which ink does the printer take?',
  ],
  [
    'we dont take the flat in the harbor to much noise and the lift is always broke',
    'Why did we not take the flat by the harbour?',
  ],
  [
    'put in the calender that the chimney sweep must come every year in october it is the law',
    'How often does the chimney sweep have to come?',
  ],
  [
    'on the phone with the insurance they pay only the half because the window was open',
    'Why did the insurance only pay half?',
  ],
  [
    'amira is to bring the sallad and we bring the gril and the coal for saturday',
    'What is Amira bringing on Saturday?',
  ],
  [
    'the doctor say my blood presure is to high no salt and come back in three month',
    'What did the doctor say about my blood pressure?',
  ],
  [
    'old phone go to grandma but first delete the foto and make the letter big',
    'What must be done before Grandma gets the old phone?',
  ],
  [
    'the man with the truck want two hundred for bring the sofa i say one fifty he say ok',
    'What did we agree for moving the sofa?',
  ],
  [
    'i for get always the pin of the blue card it is in the cook book page of the soup',
    'Where did I note the PIN of the blue card?',
  ],
  [
    'the concert is move from the nine to the sixteen same hall ticket is good still',
    'What is the new date of the concert?',
  ],
  [
    'next time in the mountain take the warm sock and the small stove we was freezing',
    'What should we pack next time for the mountains?',
  ],
];

/** One side is Spanish: evidence, question, or both in turn. */
export const LANGUAGE: Pair[] = [
  [
    'La profesora de Tomás se llama señora Ibarra y atiende los jueves',
    "What is the name of Tomás's teacher?",
  ],
  ['The rent for the garage is paid in cash on the first', '¿Cómo se paga el alquiler del garaje?'],
  ['El fontanero cobró 120 por cambiar el grifo del baño', '¿Cuánto cobró el fontanero por el grifo?'],
  ['Mi suegra no puede comer lactosa', 'What can my mother-in-law not eat?'],
  ['Grandpa keeps his will with the notary in Salamanca', '¿Dónde está el testamento del abuelo?'],
  ['Cambiamos el colchón, el nuevo tiene garantía de diez años', '¿Qué garantía tiene el colchón nuevo?'],
  ['El perro tiene que tomar la pastilla cada noche con comida', 'When does the dog have to take the pill?'],
  ['My sister is flying to Bilbao on the 9th', '¿Cuándo vuela mi hermana a Bilbao?'],
  ['La reunión de vecinos aprobó pintar la fachada de blanco', '¿De qué color van a pintar la fachada?'],
  ['Dejé la bicicleta en casa de Marta hasta septiembre', 'Where is my bicycle?'],
  [
    'The oven only works if you press the clock button first',
    '¿Qué hay que hacer para que funcione el horno?',
  ],
  ['Apunté a Lucía al campamento de julio en la sierra', '¿A qué campamento va Lucía en verano?'],
  // Held out from here.
  ['El médico me recomendó andar una hora al día y dejar el azúcar', 'What did the doctor recommend to me?'],
  ['The cleaning lady comes on Mondays and has her own key', '¿Qué día viene la señora de la limpieza?'],
  ['Pagamos la entrada del piso en marzo, treinta mil euros', '¿Cuánto pagamos de entrada por el piso?'],
  ['A mi padre le dan miedo los aviones, siempre va en tren', 'Why does my father always travel by train?'],
  ['We decided to name the boat after Grandma Rosario', '¿Qué nombre le pusimos al barco?'],
  ['El seguro del coche vence el 12 de noviembre', '¿Cuándo vence el seguro del coche?'],
  ['Mi hijo Pablo toca la trompeta en la banda del pueblo', 'Which instrument does Pablo play?'],
  ['The spare fuses are in the drawer under the microwave', '¿Dónde están los fusibles de repuesto?'],
  ['El notario nos espera el martes a las diez con los pasaportes', '¿Qué hay que llevar al notario?'],
  ['Vendimos la casa de la playa porque nadie iba en invierno', 'Why did we sell the beach house?'],
  ['Carmen lent us her projector for the wedding video', '¿Quién nos prestó el proyector?'],
  ['La vacuna del gato toca en febrero', '¿Cuándo le toca la vacuna al gato?'],
  ['El arquitecto dice que el muro de la cocina no se puede tirar', 'Which wall can we not knock down?'],
  ['The piano teacher moved the lesson to Friday at five', '¿A qué hora es la clase de piano ahora?'],
  ['Le prometí a mi madre llamarla todos los domingos', '¿Qué le prometí a mi madre?'],
  ['Olvidé el cargador en el hotel de Granada', 'Where did I leave the charger?'],
  ['Our honeymoon was in Iceland and it rained every day', '¿Dónde pasamos la luna de miel?'],
  ['El vino que le gusta a mi jefe es un albariño de la bodega Roca', '¿Qué vino le gusta a mi jefe?'],
  ['La niñera cobra doce euros la hora y no trabaja los sábados', 'How much does the babysitter charge?'],
  [
    'The gas meter reading goes to the city works every January',
    '¿Cuándo hay que enviar la lectura del contador de gas?',
  ],
  ['Quedamos en repartir los gastos del viaje a partes iguales', '¿Cómo repartimos los gastos del viaje?'],
  ['Se rompió la lavadora y el técnico viene el viernes', 'When is the washing machine technician coming?'],
  [
    'The dog is afraid of fireworks, keep him in the cellar',
    '¿Qué hacemos con el perro cuando hay fuegos artificiales?',
  ],
  [
    'Mi número de socio de la biblioteca está en la cartera marrón',
    '¿Dónde está mi número de socio de la biblioteca?',
  ],
  ['Mi abuela guarda las joyas en una lata de galletas', "Where are my grandmother's jewels kept?"],
  ['I cancelled the newspaper because nobody reads it', '¿Por qué cancelé el periódico?'],
  ['El examen de conducir de Irene es el 4 de mayo', '¿Cuándo es el examen de conducir de Irene?'],
  ['Los tomates del huerto se riegan solo por la mañana', 'When should the tomatoes be watered?'],
];
