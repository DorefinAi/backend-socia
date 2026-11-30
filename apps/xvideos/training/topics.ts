// A desk title's topic by keyword (pure), shared by the usable-data report (report-usable.ts) and the baseline's
// summary (scripts/_baseline.mts): panchayat & local elections, crime & accident, politics, government &
// administration, other. The first group that matches wins, in that order (a panchayat poll is politics too, a police
// raid is administration too: the narrower group is kept). Read on the whole title, tags included ("... | Panchayat
// Election Result 2026").
//
// Hindi terms match only as whole words or, where marked as a stem, at a word's start: "प्रधान" is not
// "प्रधानमंत्री", "आग" is not "आगाज". Nukta, chandrabindu and anusvara are ignored on both sides (OCR and desk
// spelling vary: "बड़ी"/"बडी", "पंचायत"/"पचायत" never splits a group).

export const XV_TOPICS = ["panchayat", "crime", "politics", "government", "other"] as const;
export type XvTopic = (typeof XV_TOPICS)[number];

const DEVA = "\\u0900-\\u097F";
const MARKS = /[ँं़]/g;
const fold = (s: string) => s.normalize("NFC").replace(MARKS, "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole Hindi words (`word`) or word starts (`stem*`), and Latin words in any case */
function matcher(hindi: readonly string[], latin: readonly string[]): RegExp {
  const hi = hindi.map((t) => (t.endsWith("*") ? `${escape(fold(t.slice(0, -1)))}[${DEVA}]*` : escape(fold(t))));
  const parts = [`(?<![${DEVA}])(?:${hi.join("|")})(?![${DEVA}])`];
  if (latin.length) parts.push(`(?<![A-Za-z])(?:${latin.map(escape).join("|")})(?![A-Za-z])`);
  return new RegExp(parts.join("|"), "iu");
}

const RULES: [XvTopic, RegExp][] = [
  [
    "panchayat",
    matcher(
      ["प्रधान", "उप प्रधान", "उपप्रधान", "पंचायत*", "सरपंच*", "जिला प्रमुख", "उप जिला प्रमुख", "निर्विरोध", "निकाय चुनाव", "पंचायत समिति", "वार्ड पंच", "जिला परिषद"],
      ["Panchayat", "Pradhan", "Pradhan Chunav", "Sarpanch", "Zila Pramukh", "Jila Pramukh", "Nikay"],
    ),
  ],
  [
    "crime",
    matcher(
      ["हत्या*", "मर्डर", "चोरी*", "चोर", "लूट*", "गिरफ्त*", "हादस*", "दुर्घटना*", "मौत*", "शव", "अपहरण*", "ठगी", "ठग", "फायरिंग", "तस्कर*", "डकैती", "बदमाश*", "आरोपी*", "वारदात", "दुष्कर्म*", "रेप", "एसीबी", "जब्त", "फरार", "मारपीट", "घायल", "आग", "आगजनी", "पुलिस", "थाना*", "थाने", "रिश्वत*", "साइबर", "गैंग*", "हिस्ट्रीशीटर", "नकली", "फर्जी*", "कुचल*", "डूब*", "जिंदा जला*"],
      ["ACB", "Accident", "Crime", "Murder", "Police", "Cyber", "Fire", "Blast", "Robbery", "Theft"],
    ),
  ],
  [
    "politics",
    matcher(
      ["भाजपा", "बीजेपी", "कांग्रेस*", "विधायक*", "सांसद*", "चुनाव*", "उपचुनाव*", "नेता*", "प्रतिपक्ष", "राजनीति*", "सियासत*", "सियासी", "गहलोत", "पायलट", "डोटासरा", "जूली", "बेनीवाल", "मोदी", "पीएम", "प्रधानमंत्री", "राहुल गांधी", "आरएलपी", "भाजपाई", "कांग्रेसी", "पार्टी", "प्रत्याशी*", "टिकट"],
      ["BJP", "Congress", "INC", "RLP", "AAP", "MLA", "Politics", "Political", "Election", "Gehlot", "Pilot", "Dotasra", "Jully", "Beniwal", "Modi", "Rahul Gandhi", "PM"],
    ),
  ],
  [
    "government",
    matcher(
      ["सरकार*", "मुख्यमंत्री", "मंत्री", "कैबिनेट", "कलेक्टर", "प्रशासन*", "विभाग*", "योजना*", "निरीक्षण", "अधिकारी*", "आदेश", "नियम", "बजट", "बैठक", "नगर निगम", "निगम", "हाईकोर्ट", "कोर्ट", "अदालत", "सुप्रीम कोर्ट", "अस्पताल", "स्वास्थ्य", "शिक्षा", "परीक्षा*", "भर्ती*", "जेडीए", "राज्यपाल", "सचिव", "आयोग", "पुलिस कमिश्नर"],
      ["Government", "Govt", "CM", "Collector", "JDA", "RPSC", "RSSB", "IAS", "RAS", "High Court", "Supreme Court", "Cabinet", "Budget", "Scheme", "Hospital", "SMS Hospital", "Minister"],
    ),
  ],
];

/** A person whose name holds a group's word: the union minister is not a panchayat pradhan */
const NAMES = new RegExp(["Dharmendra Pradhan", fold("धर्मेंद्र प्रधान"), fold("धर्मेन्द्र प्रधान")].map(escape).join("|"), "giu");

/** The topic of a desk title (or any headline): the first group whose words it holds, else "other" */
export function xvTopicOf(title: string): XvTopic {
  const text = fold(title).replace(NAMES, " ");
  for (const [topic, re] of RULES) if (re.test(text)) return topic;
  return "other";
}
