// Classic sci-fi and tech/computing trivia questions for Data's LCARS trivia game.
// Combined with Star Trek & deep-cut questions in lib/trivia-bank.js.

/** @typedef {import('./trivia-bank.js').TriviaQuestion} TriviaQuestion */

/** @type {TriviaQuestion[]} */
export const EXTRA_TRIVIA_QUESTIONS = [
  // --- Sci-Fi Classics (13) ------------------------------------------------
  {
    id: 'scifi-01',
    category: 'scifi',
    difficulty: 'ensign',
    question:
      'In "The Hitchhiker\'s Guide to the Galaxy," what is the Answer to the Ultimate Question of Life, the Universe, and Everything?',
    choices: ['7', '42', '108', '404'],
    answerIndex: 1,
    explanation: 'Deep Thought spent 7.5 million years calculating the answer: 42.',
  },
  {
    id: 'scifi-02',
    category: 'scifi',
    difficulty: 'ensign',
    question:
      'In Frank Herbert\'s "Dune," what is the desert planet that is the sole source of the spice melange?',
    choices: ['Caladan', 'Giedi Prime', 'Arrakis', 'Salusa Secundus'],
    answerIndex: 2,
    explanation:
      'Arrakis—known to the Fremen as Dune—is the harsh desert home of the giant sandworms.',
  },
  {
    id: 'scifi-03',
    category: 'scifi',
    difficulty: 'ensign',
    question:
      'What is the name of the sentient computer aboard Discovery One in "2001: A Space Odyssey"?',
    choices: ['WOPR', 'HAL 9000', 'MU-TH-UR 6000', 'Skynet'],
    answerIndex: 1,
    explanation:
      'HAL 9000 (Heuristically programmed ALgorithmic computer) famously refused to open the pod bay doors.',
  },
  {
    id: 'scifi-04',
    category: 'scifi',
    difficulty: 'lieutenant',
    question: 'In "Blade Runner," what empathy test is used to distinguish replicants from humans?',
    choices: ['Turing Test', 'Voight-Kampff Test', 'Gom Jabbar', 'Baseline Test'],
    answerIndex: 1,
    explanation:
      'The Voight-Kampff machine measures involuntary capillary dilation, blush response, and pupil fluctuation.',
  },
  {
    id: 'scifi-05',
    category: 'scifi',
    difficulty: 'lieutenant',
    question: 'Which author formulated the Three Laws of Robotics and later added the Zeroth Law?',
    choices: ['Arthur C. Clarke', 'Robert A. Heinlein', 'Isaac Asimov', 'Philip K. Dick'],
    answerIndex: 2,
    explanation:
      'Isaac Asimov introduced the Three Laws in "Runaround" (1942) and the Zeroth Law in "Robots and Empire."',
  },
  {
    id: 'scifi-06',
    category: 'scifi',
    difficulty: 'lieutenant',
    question:
      'What is the name of the commercial towing starship in Ridley Scott\'s "Alien" (1979)?',
    choices: ['USS Sulaco', 'USCSS Nostromo', 'USCSS Prometheus', 'Rocinante'],
    answerIndex: 1,
    explanation:
      'The USCSS Nostromo was hauling a 20-million-ton mineral refinery when MU-TH-UR diverted it to LV-426.',
  },
  {
    id: 'scifi-07',
    category: 'scifi',
    difficulty: 'lieutenant',
    question:
      'In "The Expanse," what is the Martian Corvette-class frigate stolen and renamed by James Holden\'s crew?',
    choices: ['Canterbury', 'Rocinante', 'Donnager', 'Razorback'],
    answerIndex: 1,
    explanation:
      "Originally the MCRN Tachi, Holden renamed it Rocinante after Don Quixote's horse.",
  },
  {
    id: 'scifi-08',
    category: 'scifi',
    difficulty: 'lieutenant',
    question: "What is the name of Captain Malcolm Reynolds' Firefly-class transport ship?",
    choices: ['Serenity', 'Galactica', 'Bebop', 'Heart of Gold'],
    answerIndex: 0,
    explanation: 'Mal named Serenity after the Battle of Serenity Valley.',
  },
  {
    id: 'scifi-09',
    category: 'scifi',
    difficulty: 'commander',
    question:
      'In William Gibson\'s "Neuromancer," what term did Gibson popularize for the consensual hallucination of a global network?',
    choices: ['The Metaverse', 'Cyberspace', 'The Grid', 'The Oasis'],
    answerIndex: 1,
    explanation:
      'Gibson coined "cyberspace" in "Burning Chrome" (1982) and popularized it in "Neuromancer" (1984).',
  },
  {
    id: 'scifi-10',
    category: 'scifi',
    difficulty: 'commander',
    question:
      'In Isaac Asimov\'s "Foundation," what is the mathematical discipline Hari Seldon invents to predict large-scale human history?',
    choices: ['Cliometrics', 'Psychohistory', 'Chronodynamics', 'Sociomathematics'],
    answerIndex: 1,
    explanation:
      'Psychohistory combines history, sociology, and statistical mechanics—though it cannot predict single individuals.',
  },
  {
    id: 'scifi-11',
    category: 'scifi',
    difficulty: 'lieutenant',
    question:
      'In "Battlestar Galactica" (2004), what phrase do colonial pilots shout before launching into combat?',
    choices: ['Live long and prosper', 'So say we all', 'May the Force be with you', 'Shiny'],
    answerIndex: 1,
    explanation:
      'Commander Adama\'s solemn refrain "So say we all" united the surviving Colonial Fleet.',
  },
  {
    id: 'scifi-12',
    category: 'scifi',
    difficulty: 'commander',
    question:
      'In "Ender\'s Game," what key tactical insight does Ender Wiggin teach Dragon Army in the zero-gravity Battle Room?',
    choices: [
      'Always hold the high corners',
      "The enemy's gate is down",
      'Freeze the legs first',
      'Split into pairs immediately',
    ],
    answerIndex: 1,
    explanation:
      'Reorienting mentally so "the enemy\'s gate is down" turned zero-gravity disorientation into an advantage.',
  },
  {
    id: 'scifi-13',
    category: 'scifi',
    difficulty: 'ensign',
    question: 'In "Doctor Who," what does the acronym TARDIS stand for?',
    choices: [
      'Time And Relative Dimension In Space',
      'Temporal Anomaly Research & Displacement System',
      'Trans-Astral Rapid Dimensional Ion Ship',
      'Time And Reality Displacement In Space',
    ],
    answerIndex: 0,
    explanation:
      'Time And Relative Dimension In Space—notably larger on the inside due to transcendental engineering.',
  },

  // --- Tech & Computing (15) -----------------------------------------------
  {
    id: 'tech-01',
    category: 'tech',
    difficulty: 'ensign',
    question: 'What HTTP status code means "I\'m a teapot" (defined in RFC 2324)?',
    choices: ['402', '418', '420', '451'],
    answerIndex: 1,
    explanation:
      "HTTP 418 was introduced as an April Fools' RFC (Hyper Text Coffee Pot Control Protocol) in 1998.",
  },
  {
    id: 'tech-02',
    category: 'tech',
    difficulty: 'ensign',
    question: 'What default TCP port does Redis listen on?',
    choices: ['5432', '6379', '3306', '11211'],
    answerIndex: 1,
    explanation:
      'Salvatore Sanfilippo chose 6379 because it spells MERZ (for Italian singer Alessia Merz) on a phone keypad.',
  },
  {
    id: 'tech-03',
    category: 'tech',
    difficulty: 'ensign',
    question:
      'In Git, which command replays commits from one branch on top of another base commit?',
    choices: ['git cherry-pick', 'git rebase', 'git bisect', 'git reflog'],
    answerIndex: 1,
    explanation:
      '`git rebase` reapplies a sequence of commits onto a new base, producing a linear history.',
  },
  {
    id: 'tech-04',
    category: 'tech',
    difficulty: 'lieutenant',
    question:
      'Who coined the term "debugging" after her team found an actual moth stuck in a Harvard Mark II relay in 1947?',
    choices: ['Ada Lovelace', 'Grace Hopper', 'Margaret Hamilton', 'Barbara Liskov'],
    answerIndex: 1,
    explanation:
      'Rear Admiral Grace Hopper\'s team taped the moth into the logbook with "First actual case of bug being found."',
  },
  {
    id: 'tech-05',
    category: 'tech',
    difficulty: 'lieutenant',
    question:
      'Which classic team chat tool—beloved for custom emoticons and trivia bots—did Atlassian acquire in 2012 and sunset in favor of Slack?',
    choices: ['Campfire', 'HipChat', 'JabberX', 'Mattermost'],
    answerIndex: 1,
    explanation:
      'HipChat (built on XMPP) pioneered modern team chat rooms, integrations, and legendary trivia bots.',
  },
  {
    id: 'tech-06',
    category: 'tech',
    difficulty: 'lieutenant',
    question:
      'In the CAP theorem for distributed systems, what do the letters C, A, and P stand for?',
    choices: [
      'Concurrency, Atomicity, Persistence',
      'Consistency, Availability, Partition tolerance',
      'Caching, Async, Parallelism',
      'Consensus, Authentication, Privacy',
    ],
    answerIndex: 1,
    explanation:
      'During a network partition (P), a distributed data store must choose between Consistency (C) and Availability (A).',
  },
  {
    id: 'tech-07',
    category: 'tech',
    difficulty: 'lieutenant',
    question: 'What is the time complexity of looking up a key in an average-case hash table?',
    choices: ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)'],
    answerIndex: 0,
    explanation: 'A well-distributed hash table provides O(1) amortized average lookup time.',
  },
  {
    id: 'tech-08',
    category: 'tech',
    difficulty: 'lieutenant',
    question:
      'Which Unix signal number corresponds to SIGKILL (which cannot be caught or ignored)?',
    choices: ['2', '9', '15', '11'],
    answerIndex: 1,
    explanation:
      'Signal 9 (SIGKILL) terminates a process immediately; signal 15 (SIGTERM) requests graceful shutdown.',
  },
  {
    id: 'tech-09',
    category: 'tech',
    difficulty: 'commander',
    question: 'In JavaScript, what does `typeof null` return due to a legacy bug from 1995?',
    choices: ['"null"', '"undefined"', '"object"', '"boolean"'],
    answerIndex: 2,
    explanation:
      'The original JS type tag for objects was 0, and NULL was represented as the 0x00 pointer—resulting in "object."',
  },
  {
    id: 'tech-10',
    category: 'tech',
    difficulty: 'commander',
    question: 'What does the POSIX permission bitmask `0755` grant to owner, group, and others?',
    choices: ['rwxr-xr-x', 'rw-r--r--', 'rwxrwxr-x', 'rwx------'],
    answerIndex: 0,
    explanation: '7 (4+2+1) is rwx for owner; 5 (4+1) is r-x for group and others.',
  },
  {
    id: 'tech-11',
    category: 'tech',
    difficulty: 'commander',
    question:
      'Which consensus algorithm was specifically designed by Diego Ongaro and John Ousterhout to be easier to understand than Paxos?',
    choices: ['PBFT', 'Raft', 'Zab', 'Gossip'],
    answerIndex: 1,
    explanation:
      'Raft decomposes consensus into leader election, log replication, and safety—powering etcd and Consul.',
  },
  {
    id: 'tech-12',
    category: 'tech',
    difficulty: 'lieutenant',
    question: 'What does DNS stand for?',
    choices: [
      'Dynamic Network Service',
      'Domain Name System',
      'Distributed Node Selector',
      'Data Naming Standard',
    ],
    answerIndex: 1,
    explanation: 'The Domain Name System translates human-readable hostnames into IP addresses.',
  },
  {
    id: 'tech-13',
    category: 'tech',
    difficulty: 'commander',
    question: 'In Linux, what is the special file `/dev/null` colloquially called?',
    choices: ['The swap pool', 'The bit bucket', 'The ring buffer', 'The inode sink'],
    answerIndex: 1,
    explanation:
      'Anything written to `/dev/null` (the bit bucket) is discarded, and reading it returns EOF immediately.',
  },
  {
    id: 'tech-14',
    category: 'tech',
    difficulty: 'admiral',
    question:
      'Who wrote the classic 1984 Turing Award lecture "Reflections on Trusting Trust" about self-propagating compiler backdoors?',
    choices: ['Dennis Ritchie', 'Ken Thompson', 'Donald Knuth', 'Edsger Dijkstra'],
    answerIndex: 1,
    explanation:
      'Ken Thompson demonstrated how a compiler could inject a backdoor into `login` and perpetuate itself into future compiler builds.',
  },
  {
    id: 'tech-15',
    category: 'tech',
    difficulty: 'commander',
    question:
      'In Node.js, which built-in module provides async context propagation (used right here in Data for W3C trace IDs)?',
    choices: [
      'node:worker_threads',
      'node:async_hooks',
      'node:diagnostics_channel',
      'node:perf_hooks',
    ],
    answerIndex: 1,
    explanation:
      '`AsyncLocalStorage` from `node:async_hooks` keeps trace IDs correlated across async boundaries.',
  },
];
