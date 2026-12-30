import { EXTRA_TRIVIA_QUESTIONS } from './trivia-bank-extra.js';

// Curated trivia question bank for Data's /trivia mini-game.
// Categories: 'trek' (Star Trek classics), 'deep-cuts' (Trekkie deep cuts),
// 'scifi' (classic science fiction), and 'tech' (computing & engineering).

/**
 * @typedef {'trek' | 'deep-cuts' | 'scifi' | 'tech'} TriviaCategory
 * @typedef {'ensign' | 'lieutenant' | 'commander' | 'admiral'} TriviaDifficulty
 * @typedef {{
 *   id: string,
 *   category: TriviaCategory,
 *   difficulty: TriviaDifficulty,
 *   question: string,
 *   choices: [string, string, string, string],
 *   answerIndex: 0 | 1 | 2 | 3,
 *   explanation: string,
 * }} TriviaQuestion
 */

/** @type {Record<TriviaCategory, string>} */
export const CATEGORY_LABELS = {
  trek: 'Star Trek',
  'deep-cuts': 'Trekkie Deep Cuts',
  scifi: 'Sci-Fi Classics',
  tech: 'Tech & Computing',
};

/** @type {Record<TriviaDifficulty, { label: string, points: number }>} */
export const DIFFICULTY_META = {
  ensign: { label: 'Ensign', points: 1 },
  lieutenant: { label: 'Lieutenant', points: 2 },
  commander: { label: 'Commander', points: 3 },
  admiral: { label: 'Admiral', points: 4 },
};

/** @type {TriviaQuestion[]} */
export const TRIVIA_QUESTIONS = [
  // --- Star Trek Classics (20) ---------------------------------------------
  {
    id: 'trek-01',
    category: 'trek',
    difficulty: 'ensign',
    question: 'What is the registry number of the USS Enterprise-D?',
    choices: ['NCC-1701', 'NCC-1701-A', 'NCC-1701-D', 'NX-74205'],
    answerIndex: 2,
    explanation: 'The Galaxy-class USS Enterprise-D carried registry NCC-1701-D from 2363 to 2371.',
  },
  {
    id: 'trek-02',
    category: 'trek',
    difficulty: 'ensign',
    question: "What is the name of Lt. Commander Data's pet cat?",
    choices: ['Stripe', 'Spot', 'Felix', 'Porthos'],
    answerIndex: 1,
    explanation: 'Spot is my feline companion, immortalized in my poem "Ode to Spot."',
  },
  {
    id: 'trek-03',
    category: 'trek',
    difficulty: 'ensign',
    question: 'Who created Lt. Commander Data?',
    choices: ['Dr. Richard Daystrom', 'Dr. Noonien Soong', 'Dr. Lewis Zimmerman', 'Dr. Ira Graves'],
    answerIndex: 1,
    explanation: 'Dr. Noonien Soong constructed me on the Omicron Theta colony.',
  },
  {
    id: 'trek-04',
    category: 'trek',
    difficulty: 'ensign',
    question: 'What beverage does Captain Picard famously order from his Ready Room replicator?',
    choices: [
      'Raktajino, extra hot',
      'Tea, Earl Grey, hot',
      'Chamomile tea, iced',
      'Syntheholic Scotch',
    ],
    answerIndex: 1,
    explanation: 'Captain Picard\'s exact replicator specification is "Tea, Earl Grey, hot."',
  },
  {
    id: 'trek-05',
    category: 'trek',
    difficulty: 'ensign',
    question: 'Which starship was stranded in the Delta Quadrant for seven years?',
    choices: ['USS Defiant', 'USS Equinox', 'USS Voyager', 'USS Cerritos'],
    answerIndex: 2,
    explanation:
      'The Intrepid-class USS Voyager (NCC-74656) was pulled 70,000 light-years by the Caretaker.',
  },
  {
    id: 'trek-06',
    category: 'trek',
    difficulty: 'ensign',
    question: 'What was Deep Space Nine originally called under Cardassian occupation?',
    choices: ['Empok Nor', 'Terok Nor', "Chin'toka", 'Cardassia Prime'],
    answerIndex: 1,
    explanation:
      'The Cardassians built the ore-processing station as Terok Nor before withdrawing from Bajor.',
  },
  {
    id: 'trek-07',
    category: 'trek',
    difficulty: 'ensign',
    question: 'What is the Borg designation given to Captain Picard after his assimilation?',
    choices: ['Seven of Nine', 'Third of Five', 'Locutus of Borg', 'Vox of Borg'],
    answerIndex: 2,
    explanation:
      'The Collective designated Captain Picard "Locutus of Borg" during the Battle of Wolf 359.',
  },
  {
    id: 'trek-08',
    category: 'trek',
    difficulty: 'ensign',
    question: 'What is the name of the lounge on Deck 10 of the Enterprise-D?',
    choices: ["Quark's", 'Ten Forward', 'The Mess Hall', 'Observation Lounge'],
    answerIndex: 1,
    explanation: 'Ten Forward sits on Deck 10, Forward Section 1, tended by Guinan.',
  },
  {
    id: 'trek-09',
    category: 'trek',
    difficulty: 'lieutenant',
    question: 'What is the name of the curved Klingon melee weapon Worf favors?',
    choices: ["Mek'leth", "D'k tahg", "Bat'leth", 'Lirpa'],
    answerIndex: 2,
    explanation: 'The bat\'leth ("sword of honor") was forged by Kahless the Unforgettable.',
  },
  {
    id: 'trek-10',
    category: 'trek',
    difficulty: 'lieutenant',
    question:
      'Which Starfleet officer holds the rank of Chief Operations Officer on Deep Space Nine?',
    choices: ['Julian Bashir', "Miles O'Brien", 'Jadzia Dax', 'Kira Nerys'],
    answerIndex: 1,
    explanation:
      "Chief Petty Officer Miles Edward O'Brien transferred from the Enterprise-D transporter room to DS9.",
  },
  {
    id: 'trek-11',
    category: 'trek',
    difficulty: 'lieutenant',
    question: 'What is the name of the first human to achieve warp flight in Star Trek lore?',
    choices: ['Jonathan Archer', 'Zefram Cochrane', 'Henry Archer', 'Christopher Pike'],
    answerIndex: 1,
    explanation:
      'Zefram Cochrane flew the Phoenix on April 5, 2063, prompting First Contact with the Vulcans.',
  },
  {
    id: 'trek-12',
    category: 'trek',
    difficulty: 'lieutenant',
    question:
      'Which beverage does Guinan introduce to Worf that he proclaims "a warrior\'s drink"?',
    choices: ['Bloodwine', 'Prune juice', 'Root beer', 'Kanar'],
    answerIndex: 1,
    explanation:
      'In "Yesterday\'s Enterprise," Guinan served Worf chilled prune juice, which he found most satisfactory.',
  },
  {
    id: 'trek-13',
    category: 'trek',
    difficulty: 'lieutenant',
    question: 'What musical instrument does Commander William Riker play?',
    choices: ['Violin', 'Trumpet', 'Trombone', 'Saxophone'],
    answerIndex: 2,
    explanation:
      'Commander Riker is an enthusiastic jazz trombonist, though he struggles with "Night Bird."',
  },
  {
    id: 'trek-14',
    category: 'trek',
    difficulty: 'lieutenant',
    question:
      'What is the name of the Starfleet directive forbidding interference with pre-warp civilizations?',
    choices: ['Omega Directive', 'Prime Directive', 'General Order 7', 'Temporal Prime Directive'],
    answerIndex: 1,
    explanation:
      'Starfleet General Order 1, the Prime Directive, prohibits interfering with developing cultures.',
  },
  {
    id: 'trek-15',
    category: 'trek',
    difficulty: 'lieutenant',
    question: 'What species is Quark on Deep Space Nine?',
    choices: ['Cardassian', 'Bajoran', 'Ferengi', 'Trill'],
    answerIndex: 2,
    explanation:
      'Quark is a Ferengi barkeep who quotes the Rules of Acquisition with remarkable frequency.',
  },
  {
    id: 'trek-16',
    category: 'trek',
    difficulty: 'lieutenant',
    question: "What is the name of Spock's Vulcan father?",
    choices: ['Soval', 'Sarek', 'Surak', 'Sybok'],
    answerIndex: 1,
    explanation:
      'Ambassador Sarek of Vulcan married human Amanda Grayson and served the Federation for over a century.',
  },
  {
    id: 'trek-17',
    category: 'trek',
    difficulty: 'commander',
    question: 'Which starship class is the USS Defiant (NX-74205)?',
    choices: ['Sovereign-class', 'Intrepid-class', 'Defiant-class', 'Akira-class'],
    answerIndex: 2,
    explanation:
      'The USS Defiant was the prototype of the Defiant-class escort vessel designed to fight the Borg.',
  },
  {
    id: 'trek-18',
    category: 'trek',
    difficulty: 'commander',
    question: "What is the name of Captain Kirk's infamous Starfleet Academy no-win scenario?",
    choices: [
      'The Tholian Web',
      'The Kobayashi Maru',
      'The Picard Maneuver',
      'The Corbomite Maneuver',
    ],
    answerIndex: 1,
    explanation:
      'Cadet Kirk reprogrammed the Kobayashi Maru simulation because he did not believe in a no-win scenario.',
  },
  {
    id: 'trek-19',
    category: 'trek',
    difficulty: 'commander',
    question: "Which species operates the Caretaker array in Voyager's pilot episode?",
    choices: ['The Kazon', 'The Ocampa', 'The Nacene', 'The Vidiians'],
    answerIndex: 2,
    explanation: 'The Caretaker and Suspiria were extragalactic beings known as the Nacene.',
  },
  {
    id: 'trek-20',
    category: 'trek',
    difficulty: 'lieutenant',
    question: 'Which fictional detective does Data love role-playing on the holodeck?',
    choices: ['Dixon Hill', 'Sherlock Holmes', 'Hercule Poirot', 'Philip Marlowe'],
    answerIndex: 1,
    explanation:
      'While Captain Picard favors Dixon Hill, Geordi and I frequent 221B Baker Street as Holmes and Watson.',
  },

  // --- Trekkie Deep Cuts (27) ----------------------------------------------
  {
    id: 'deep-01',
    category: 'deep-cuts',
    difficulty: 'commander',
    question: 'In "Darmok," what does the Tamarian metaphor "Shaka, when the walls fell" signify?',
    choices: ['Victory in battle', 'Failure or defeat', 'A new alliance', 'Sudden enlightenment'],
    answerIndex: 1,
    explanation:
      'Captain Dathon used "Shaka, when the walls fell" to convey failure, contrasting with "Sokath, his eyes uncovered."',
  },
  {
    id: 'deep-02',
    category: 'deep-cuts',
    difficulty: 'commander',
    question: 'What is the opening line of Data\'s poem "Ode to Spot"?',
    choices: [
      'Spot is a feline of orange hue',
      'Felis catus is your taxonomic nomenclature',
      'O quadruped of nimble grace',
      'A mammal of the family Felidae',
    ],
    answerIndex: 1,
    explanation:
      '"Felis catus is your taxonomic nomenclature, an endothermic quadruped, carnivorous by nature."',
  },
  {
    id: 'deep-03',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'In "The Measure of a Man," who is the Starfleet cyberneticist seeking to disassemble Data?',
    choices: [
      'Commander Bruce Maddox',
      'Admiral Anthony Haftel',
      'Dr. Ira Graves',
      'Commander Dexter Remmick',
    ],
    answerIndex: 0,
    explanation:
      "Commander Bruce Maddox wanted to study my positronic net, which Captain Louvois ruled against after Picard's defense.",
  },
  {
    id: 'deep-04',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'What is the name of the extinct planet whose probe lets Picard live an entire lifetime in "The Inner Light"?',
    choices: ['El-Adrel IV', 'Kataan', 'Iconia', 'Aldea'],
    answerIndex: 1,
    explanation:
      'Picard lived decades as Kamin on Kataan and kept the Ressikan flute found inside the probe.',
  },
  {
    id: 'deep-05',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'In DS9\'s "In the Pale Moonlight," which Romulan senator famously declares "It\'s a faaaake!"?',
    choices: ['Senator Cretak', 'Senator Vreenak', 'Commander Tomalak', "Subcommander T'Rul"],
    answerIndex: 1,
    explanation:
      "Senator Vreenak detected the forged optolythic data rod just before Garak's explosive contingency plan.",
  },
  {
    id: 'deep-06',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'What mysterious hardware item do Nog and Jake Sisko repeatedly trade on DS9 without knowing what it does?',
    choices: [
      'Reverse-ratcheting routers',
      'Self-sealing stem bolts',
      'Phase-discriminating relays',
      'Bio-neural gel packs',
    ],
    answerIndex: 1,
    explanation:
      'They traded 5,000 wrappages of Cardassian yamok sauce for 100 gross of self-sealing stem bolts.',
  },
  {
    id: 'deep-07',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'In DS9\'s "The Way of the Warrior," which human beverage do Quark and Garak compare to the Federation?',
    choices: ['Coffee', 'Root beer', 'Lemonade', 'Ginger ale'],
    answerIndex: 1,
    explanation:
      'Garak called root beer "vile" and "so bubbly and cloying and happy," then admitted: "Just like the Federation."',
  },
  {
    id: 'deep-08',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'Which alien grain were the Tribbles eating in the TOS episode "The Trouble with Tribbles"?',
    choices: ['Plomeek grain', 'Quadrotriticale', 'Hasperat wheat', 'Leola root'],
    answerIndex: 1,
    explanation:
      'Quadrotriticale was a four-lobed hybrid of wheat and rye stored on Deep Space Station K-7.',
  },
  {
    id: 'deep-09',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'In "The Wrath of Khan," which planet did Chekov wrongly believe he was beaming down to instead of Ceti Alpha V?',
    choices: ['Ceti Alpha IV', 'Ceti Alpha VI', 'Regula I', 'Mutara IV'],
    answerIndex: 1,
    explanation:
      "Ceti Alpha VI exploded six months after Khan was marooned, shifting Ceti Alpha V's orbit into a wasteland.",
  },
  {
    id: 'deep-10',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'What is the name of the android daughter Data built in the TNG episode "The Offspring"?',
    choices: ['Juliana', 'Soji', 'Lal', 'Dahj'],
    answerIndex: 2,
    explanation:
      'I named her Lal, meaning "beloved" in Hindi. She achieved emotional capacity before suffering cascade failure.',
  },
  {
    id: 'deep-11',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      "Which planet was Commander Riker's transporter duplicate, Thomas Riker, stranded on for eight years?",
    choices: ['Nervala IV', 'Risa', 'Setlik III', 'Galois V'],
    answerIndex: 0,
    explanation:
      "A distortion field around Nervala IV bounced the USS Potemkin's confinement beam, creating Thomas Riker.",
  },
  {
    id: 'deep-12',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'What game was young Jean-Luc Picard playing when a Nausicaan stabbed him through the heart?',
    choices: ['Tongo', 'Dom-jot', 'Stratagema', 'Kadis-kot'],
    answerIndex: 1,
    explanation:
      'Picard confronted Nausicaans cheating at dom-jot at Starbase Earhart, resulting in his artificial heart.',
  },
  {
    id: 'deep-13',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question: 'What is the 34th Rule of Acquisition (often confused by Quark with the 35th)?',
    choices: [
      'Peace is good for business',
      'War is good for business',
      'Never place friendship above profit',
      'Greed is eternal',
    ],
    answerIndex: 1,
    explanation:
      'Rule 34 is "War is good for business"; Rule 35 is "Peace is good for business." Easy to mix up!',
  },
  {
    id: 'deep-14',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'What was the name of the Klingon outpost the Enterprise-C sacrificed itself defending in "Yesterday\'s Enterprise"?',
    choices: ['Khitomer', 'Narendra III', "Qo'noS", 'Boreth'],
    answerIndex: 1,
    explanation:
      "Captain Rachel Garrett's defense of Narendra III against four Romulan Warbirds cemented the Klingon-Federation alliance.",
  },
  {
    id: 'deep-15',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'In TNG\'s "Chain of Command," how many lights does Gul Madred actually illuminate while interrogating Picard?',
    choices: ['Three', 'Four', 'Five', 'Six'],
    answerIndex: 1,
    explanation:
      '"There are four lights!" Picard resisted Madred\'s attempt to break him into saying five.',
  },
  {
    id: 'deep-16',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'What is the name of the anaphasic lifeform living in Beverly Crusher\'s grandmother\'s candle in "Sub Rosa"?',
    choices: ['Ronin', 'Nagilum', 'Armus', 'Kieran'],
    answerIndex: 0,
    explanation:
      'Ronin inhabited the Howard family heirloom candle on the Scottish-themed colony of Caldos.',
  },
  {
    id: 'deep-17',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'Which two Voyager crew members were merged by a transporter accident and an alien orchid into "Tuvix"?',
    choices: [
      'Tuvok and Tom Paris',
      'Tuvok and Neelix',
      'Chakotay and Neelix',
      'Tuvok and Harry Kim',
    ],
    answerIndex: 1,
    explanation:
      "A symbiogenetic flower fused Tuvok and Neelix into Tuvix, presenting Captain Janeway with one of Trek's most debated dilemmas.",
  },
  {
    id: 'deep-18',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'In Voyager\'s notorious episode "Threshold," what happens to Tom Paris and Janeway after exceeding Warp 10?',
    choices: [
      'They turn into pure energy',
      'They hyper-evolve into giant salamanders',
      'They age backward into infants',
      'They swap minds with Borg drones',
    ],
    answerIndex: 1,
    explanation:
      'Breaking the transwarp barrier caused hyper-evolution into amphibians—and they left three offspring on an alien world.',
  },
  {
    id: 'deep-19',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'What is the name of the ship Data was rescued from by the USS Tripoli before entering Starfleet Academy?',
    choices: ['USS Stargazer', 'Omicron Theta colony (no ship)', 'SS Vico', 'USS Pegasus'],
    answerIndex: 1,
    explanation:
      "The USS Tripoli discovered me deactivated in Dr. Soong's laboratory on the Omicron Theta colony in 2338.",
  },
  {
    id: 'deep-20',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'How does the Enterprise-D crew ultimately contain the self-aware hologram Professor Moriarty in "Ship in a Bottle"?',
    choices: [
      'Deleting his program at the main computer core',
      'Trapping him inside a miniature holodeck memory module',
      'Transferring him to a Soong-type body',
      'Beaming him to Starbase 173',
    ],
    answerIndex: 1,
    explanation:
      'Reginald Barclay and I placed Moriarty and Countess Regina into a self-contained memory cube exploring a simulated galaxy.',
  },
  {
    id: 'deep-21',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'Which Utopia Planitia engineer did Geordi La Forge accidentally recreate as a romantic hologram in "Booby Trap"?',
    choices: ['Dr. Leah Brahms', 'Lt. Sonya Gomez', 'Ensign Robin Lefler', 'Dr. Hannah Bates'],
    answerIndex: 0,
    explanation:
      'Meeting the real Dr. Leah Brahms later in "Galaxy\'s Child" proved statistically awkward for Commander La Forge.',
  },
  {
    id: 'deep-22',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'In "The Battle," what is the name of the Constellation-class ship Captain Picard commanded for 22 years?',
    choices: ['USS Excelsior', 'USS Stargazer', 'USS Reliant', 'USS Hood'],
    answerIndex: 1,
    explanation:
      'Aboard the USS Stargazer (NCC-2893), Picard invented the Picard Maneuver at the Battle of Maxia.',
  },
  {
    id: 'deep-23',
    category: 'deep-cuts',
    difficulty: 'commander',
    question:
      'What is the name of the Cardassian tailor on Deep Space Nine who insists he is "just plain, simple" himself?',
    choices: ['Gul Dukat', 'Elim Garak', 'Enabran Tain', 'Legate Damar'],
    answerIndex: 1,
    explanation:
      'Elim Garak—former Obsidian Order operative—maintained his cover as a humble Promenade tailor.',
  },
  {
    id: 'deep-24',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'In TNG\'s "Peak Performance," how does Data defeat Zakdorn master strategist Sirna Kolrami at Strategema?',
    choices: [
      'Sacrificing his center pieces in turn 12',
      'Playing solely for a stalemate until Kolrami quits',
      'Exploiting a hardware bug in the console',
      "Copying Picard's opening gambit",
    ],
    answerIndex: 1,
    explanation:
      '"I busted him up." By abandoning attempts to win and playing purely for a draw, I drove Kolrami to resign.',
  },
  {
    id: 'deep-25',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'Which battle against the Cardassians haunted Chief O\'Brien and made him say he hated "what I became"?',
    choices: [
      'Battle of Wolf 359',
      'Massacre at Setlik III',
      "Battle of Chin'toka",
      'Siege of AR-558',
    ],
    answerIndex: 1,
    explanation:
      "Serving as tactical officer on the USS Rutledge, O'Brien survived the Cardassian raid on Setlik III.",
  },
  {
    id: 'deep-26',
    category: 'deep-cuts',
    difficulty: 'commander',
    question: 'What species does Ten Forward bartender Guinan belong to?',
    choices: ['Betazoid', 'El-Aurian', 'Trill', 'Bajoran'],
    answerIndex: 1,
    explanation:
      'El-Aurians are a long-lived species of "listeners" whose homeworld was scattered by the Borg.',
  },
  {
    id: 'deep-27',
    category: 'deep-cuts',
    difficulty: 'admiral',
    question:
      'When Q temporarily loses his powers in "Deja Q," what does he gift Data before vanishing with a mariachi band?',
    choices: [
      'An emotion chip',
      'A brief burst of genuine laughter',
      'A Stradivarius violin',
      'A poker hand of five aces',
    ],
    answerIndex: 1,
    explanation:
      'Q granted me a momentary experience of genuine laughter—an unexpected and quite delightful parting gift.',
  },

  ...EXTRA_TRIVIA_QUESTIONS,
];
