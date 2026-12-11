// Owner, 2 Dec 2026: a Rajasthan story in Delhi is #RajasthanWithFirstIndia whatever the file name says, and leads with
// "#Delhi:"; a no-reporter file (TV desk, MJSM) with nothing of Rajasthan's in it is #FirstIndiaNews. Real files of 1-2 Dec.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BRAND_NATIONAL, BRAND_RAJASTHAN, PlaceBook, composeBreaking, isRajasthanStory, parseBreaking, parseHandleRules, parseHashtagNormalise,
  parsePartyHandles, parsePlacesData, parseReporterHandles, parseSubjectHandles, pickReporter, slotFromTags, type BreakingDraft,
} from "../src";

const cfg = (f: string) => JSON.parse(readFileSync(new URL(`../../../apps/worker/config/${f}`, import.meta.url), "utf8"));
const book = new PlaceBook(parsePlacesData(cfg("rajasthan-places.json")));
const rules = parseHandleRules(cfg("district-handles.json"));
const reporters = parseReporterHandles(cfg("reporter-handles.json"));
const opts = {
  subjects: parseSubjectHandles(cfg("subject-handles.json")), reporters, parties: parsePartyHandles(cfg("party-handles.json")),
  normaliser: parseHashtagNormalise(cfg("hashtag-normalise.json"), undefined, book.districts.map((d) => d.tag)),
};

/** As the worker composes it: the brand from isRajasthanStory */
function worker(name: string, lines: string[]): BreakingDraft & { rajasthan: boolean } {
  const p = parseBreaking(`${name.replace(/\.txt$/, "")}\r\n\r\n${lines.join("\r\n")}\r\n`, name, book);
  const slot = slotFromTags(p.tags);
  const rajasthan = isRajasthanStory(book, p.district, p.tags, [p.headline, ...p.points], pickReporter(slot.reporterToken, reporters).match?.districts);
  return { ...composeBreaking({ ...p, rajasthan, reporterToken: slot.reporterToken, fileDistrict: slot.district, unknownBureauCode: slot.unknownCode }, rules, book, opts), rajasthan };
}
const line1 = (d: BreakingDraft) => d.bodyText.split("\n")[0]!;

const CM_VISIT = [
  "मुख्यमंत्री भजनलाल शर्मा का दिल्ली दौरा",
  "जोधपुर हाउस से दिल्ली एयरपोर्ट के लिए रवाना हुए CM भजनलाल शर्मा",
  "कल दिल्ली में लोकसभा स्पीकर ओम बिरला से की मुलाकात",
];

describe("rule 1: the CM's Delhi visit is Rajasthan's, with or without dl in the file name", () => {
  it.each([
    ["BTN_RJ_BREAKING_2318_2DEC_VT_CONTROL_ASHVINI_BIG_FULL_CM.txt"],
    ["BTN_RJ_BREAKING_2015_2DEC_mh_CONTROL_ashvini_dl_big_cm.txt"],
    ["BTN_RJ_BREAKING_2318_2DEC_VT_CONTROL_TV_BIG_FULL_CM.txt"],
  ])("%s → \"#Delhi:\" in front, and #FirstIndiaNews (owner, 11 Dec 2026: Delhi never carries the Rajasthan brand)", (name) => {
    const d = worker(name, CM_VISIT);
    expect(d.rajasthan).toBe(true);
    expect(d.hashtags[0]).toBe(`#${BRAND_NATIONAL}`);
    expect(line1(d)).toMatch(/^#Delhi: /);
  });
  it("a CM story filed under dl with no Delhi event in the copy is not '#Delhi:' + Rajasthan brand (9 Dec, file 2126)", () => {
    const d = worker("BTN_RJ_BREAKING_2126_9DEC_mh_CONTROL_gaurav_mishra_dl_big_cm.txt", [
      "मुख्यमंत्री भजनलाल शर्मा करेंगे राजस्थान फाउंडेशन के NRR चैप्टर्स से मुलाकात",
      "मुख्यमंत्री कार्यालय में देश-विदेश में स्थित चैप्टर्स के अध्यक्षों से होगी चर्चा",
      "रामावतार किला दिल्ली",
    ]);
    expect(!(d.hashtags[0] === `#${BRAND_RAJASTHAN}` && /#Delhi/.test(line1(d)))).toBe(true);
  });
  it("a Rajasthan district named in the headline also keeps a dl file Rajasthan's", () => {
    const d = worker("BTN_RJ_BREAKING_6098_2NOV_US_CONTROL_ashvini_dl_big_full.txt", ["झुंझुनूं के छापोली में करंट लगने से 8 मजदूरों की मौत का मामला", "सुप्रीम कोर्ट में सुनवाई"]);
    expect(d.rajasthan).toBe(true);
  });
  it("a dl file with nothing of Rajasthan's stays national", () => {
    const d = worker("BTN_RJ_BREAKING_2046_1DEC_mh_CONTROL_ashvini_dl_big.txt", ["केंद्रीय मंत्री भूपेंद्र यादव दिल्ली में", "पर्यावरण मंत्रालय की बैठक में होंगे शामिल"]);
    expect(d.rajasthan).toBe(false);
    expect(d.hashtags[0]).toBe(`#${BRAND_NATIONAL}`);
  });
  it("weak signals do not flip a dl file: a bare विधानसभा, a town elsewhere in the text", () => {
    expect(worker("BTN_RJ_BREAKING_6051_30OCT_US_CONTROL_Ashvini_dl_big.txt", ["एक देश, एक चुनाव पर JPC की अहम बैठक", "लोकसभा और विधानसभा चुनाव एक साथ कराने पर चर्चा"]).rajasthan).toBe(false);
  });
  it("Rohit Godara's gang is not minister Sumit Godara", () => {
    expect(worker("BTN_RJ_BREAKING_2050_1DEC_mh_CONTROL_kumarGorav_dl_big.txt", ["पीतमपुरा फायरिंग केस में पुलिस की कार्रवाई", "पुलिस ने रोहित गोदारा गैंग के 3 शूटर किए गिरफ्तार"]).rajasthan).toBe(false);
  });
  it("the national desk keeps its rule", () => {
    expect(worker("BTN_RJ_BREAKING_2321_2DEC_VT_CONTROL_nws_BIG.txt", ["दिल्ली", "परिसीमन विधेयक पारित", "राजस्थान की सीटें बढ़ेंगी"]).rajasthan).toBe(false);
  });
});

describe("rule 2: a no-reporter file with nothing of Rajasthan's, naming a place outside, is national", () => {
  it.each([
    ["BTN_RAJ_BREAKING_1316_1DEC_NDR_CONTROLL_TV_BIG_FULL.txt", ["लोकसभा की कार्यवाही जारी", "लोकसभा में परिसीमन बिल पर चर्चा", "SIR में जिंदा लोगों के वोट कटे : वेणुगोपाल", "हमारे MP को दिल्ली नहीं आने दे रहे : वेणुगोपाल"]],
    ["BTN_RAJ_BREAKING_1311_1DEC_NDR_CONTROLL_TV_BIG_FULL.txt", ["कांग्रेस सांसदों को रोक रहे : जयराम रमेश", "हार के डर से रोक रहे सांसदों को  : जयराम रमेश", "कांग्रेस MP को दिल्ली आने नहीं दे रहे  : जयराम रमेश"]],
  ])("%s → #FirstIndiaNews", (name, lines) => {
    const d = worker(name, lines);
    expect(d.rajasthan).toBe(false);
    expect(d.hashtags[0]).toBe(`#${BRAND_NATIONAL}`);
  });
  it("a no-reporter file naming no place stays Rajasthan's", () => {
    expect(worker("BTN_RAJ_BREAKING_1320_1DEC_NDR_CONTROLL_TV_BIG_FULL.txt", ["सड़क हादसे में दो की मौत", "पुलिस मौके पर पहुंची"]).rajasthan).toBe(true);
  });
  it("…and so does one about प्रदेश, the desk's word for Rajasthan", () => {
    expect(worker("BTN_RJ_BREAKING_6810_VG_16NOV_CONTROL_ROOM_BIG_FULL_SCREEN.txt", ["प्रदेश के कई इलाकों में बदला मौसम", "कई जिलों में हुई बारिश", "दिल्ली की ओर से आ रही ठंडी हवाएं"]).rajasthan).toBe(true);
  });
  it("…and one under a Rajasthan district code", () => {
    expect(worker("BTN_RJ_BREAKING_2028_9NOV_mh_CONTROL_Jpr9_big.txt", ["लोहा मंडी रोड पेट्रोल पंप के पास पड़ा मिला शव", "पुलिस मौके पर पहुंची", "दिल्ली नंबर की गाड़ी मौके पर"]).rajasthan).toBe(true);
  });
  it("an MJSM post by a national leader is national, place or not", () => {
    expect(worker("btn_rj_breaking_9968_1dec_yn_control_MJSM.txt", ["प्रियंका गांधी की पोस्ट", "LIVE: LoP Rahul Gandhi | The Delimitation (Second) Bill 2026 | Lok Sabha | New Delhi"]).rajasthan).toBe(false);
    expect(worker("btn_rj_breaking_9970_1dec_yn_control_MJSM.txt", ["रक्षा मंत्री राजनाथ सिंह की पोस्ट", "सेना के जवानों को दी शुभकामनाएं"]).rajasthan).toBe(false);
  });
  it("…but one naming Rajasthan stays Rajasthan's", () => {
    expect(worker("btn_rj_breaking_9971_1dec_yn_control_MJSM.txt", ["गृहमंत्री अमित शाह की पोस्ट", "राजस्थान पुलिस को दी बधाई"]).rajasthan).toBe(true);
  });
  it("a leader of Rajasthan in the headline keeps a no-reporter file Rajasthan's", () => {
    expect(worker("btn_rj_breaking_9941_1dec_yn_control_MJSM.txt", ["पीसीसी चीफ गोविन्द सिंह डोटासरा की पोस्ट", "दिल्ली में कांग्रेस की बैठक"]).rajasthan).toBe(true);
  });
});

describe("rule 3: \"#Delhi:\" in front only for a city the headline names", () => {
  it("not from a point", () => {
    const d = worker("BTN_RJ_BREAKING_6802_VG_22NOV_CONTROL_ROOM_BIG_FULL.txt", ["मुख्य सचिव वी.श्रीनिवास का दौरा पूरा", "दिल्ली होकर जयपुर लौटेंगे"]);
    expect(d.rajasthan).toBe(true);
    expect(line1(d)).not.toMatch(/^#Delhi/);
  });
  it("not on a leader's post", () => {
    const d = worker("BTN_RJ_BREAKING_6159_26NOV_US_CONTROL_MJSM.txt", ["लोकसभा स्पीकर ओम बिरला की पोस्ट", "मुंबई हमले के शहीदों को नमन"]);
    expect(line1(d)).not.toMatch(/^#Mumbai/);
  });
  it("not from a route: दिल्ली-मुंबई एक्सप्रेस-वे", () => {
    const d = worker("BTN_RJ_BREAKING_6820_VG_02NOV_CONTROL_ROOM_BIG_FULL.txt", ["दिल्ली-मुंबई एक्सप्रेस-वे ने राजस्थान के फेस्टिव ट्रैफिक को दी रफ्तार", "दौसा और अलवर में बढ़ा ट्रैफिक"]);
    expect(`${d.bodyText} ${d.hashtags.join(" ")}`).not.toMatch(/#Delhi/);
  });
});

describe("2 Dec, the owner's answers and the desk's own edits of 30 Nov–2 Dec", () => {
  it("the Speaker or a union minister at a national event is national (answer 1)", () => {
    const d = worker("BTN_RJ_BREAKING_2335_30NOV_VT_CONTROL_TV_WEB_DB_BIG_FULL.txt", ["संसद भवन में ओम बिरला के साथ मुलाकात", "लोकसभा स्पीकर से मिल रहे अमित शाह"]);
    expect(d.rajasthan).toBe(false);
    expect(line1(d)).toMatch(/^#Delhi: /);
    expect(worker("BTN_RJ_BREAKING_2033_1DEC_mh_CONTROL_mukesh_dl_big.txt", ["बीजेपी सांसद अभिजीत गंगोपाध्याय का निधन", "लोकसभा अध्यक्ष ओम बिरला ने जताया शोक"]).rajasthan).toBe(false);
  });
  it("…but the Speaker beside the CM, or in Kota, stays Rajasthan's", () => {
    expect(worker("BTN_RJ_BREAKING_2318_2DEC_VT_CONTROL_TV_BIG_FULL_CM.txt", CM_VISIT).rajasthan).toBe(true);
    expect(worker("btn_rj_breaking_9901_1dec_yn_control_MJSM.txt", ["लोकसभा स्पीकर ओम बिरला की पोस्ट", "कोटा में नए अस्पताल का लोकार्पण"]).rajasthan).toBe(true);
  });
  it.each([
    ["btn_rj_breaking_30Nov_vks_1502_control_tv_big_breaking_full.txt", ["लोकसभा में परिसीमन बिल पर चर्चा जारी", "लोकसभा में चिराग पासवान का बयान", "गठबंधन दिल से होता है: चिराग"]],
    ["btn_rj_breaking_9904_2dec_yn_control_tv_big_.txt", ["लोकसभा के बाद आज राज्यसभा में पेश होगा परिसीमन बिल", "कल दो-तिहाई बहुमत से पारित हुआ महिला आरक्षण से जुड़ा विधेयक"]],
    ["btn_rj_breaking_9966_1dec_yn_control_ashvini_big.txt", ["परिसीमन विधेयक पर मतदान स्थगित करने की मांग", "लोकसभा अध्यक्ष को कांग्रेस की ओर से पत्र"]],
  ])("Parliament with nothing of Rajasthan's: %s → #FirstIndiaNews, \"#Delhi:\" in front (as the desk fixed it)", (name, lines) => {
    const d = worker(name, lines);
    expect(d.rajasthan).toBe(false);
    expect(d.hashtags[0]).toBe(`#${BRAND_NATIONAL}`);
    expect(line1(d)).toMatch(/^#Delhi: /);
  });
  it("a Jaipur reporter's Parliament angle and \"प्रदेश\" stay Rajasthan's", () => {
    expect(worker("BTN_RJ_BREAKING_6036_30NOV_US_CONTROL_Dinesh_Dangi_jpr_karari_big.txt", ["नेता विपक्ष राहुल गांधी का बयान", "कहा-'परिसीमन बिल को लेकर इतनी जल्दी क्यों है'"]).rajasthan).toBe(true);
    expect(worker("btn_rj_breaking_9991_1dec_yn_control_TV_big_full.txt", ["BJP प्रदेश मुख्यालय के बाहर जबरदस्त आतिशबाजी", "महिला आरक्षण परिसीमन बिल पास होने पर मनाया जा रहा जश्न"]).rajasthan).toBe(true);
  });
  it("\"संसदीय कार्य मंत्री\" is the state's minister, not Parliament", () => {
    expect(worker("BTN_RJ_BREAKING_2340_2DEC_VT_CONTROL_TV_BIG.txt", ["संसदीय कार्य मंत्री का बयान", "विधेयक पर चर्चा होगी"]).rajasthan).toBe(true);
  });
  it("\"दिल्लीः\" (a visarga for the colon) is the desk's place: \"#Delhi:\" in front", () => {
    const d = worker("BTN_RJ_BREAKING_2312_30NOV_VT_CONTROL_TV_WEB_DB_BIG.txt", ["दिल्लीः DRDO भवन में 42वीं DRDO डायरेक्टर्स कॉन्क्लेव", "राजनाथ सिंह करेंगे 2 दिवसीय सम्मेलन का उद्घाटन"]);
    expect(line1(d)).toBe("#Delhi: DRDO भवन में 42वीं DRDO डायरेक्टर्स कॉन्क्लेव");
  });
  it("a Rajasthan story opening with दिल्ली keeps \"#Delhi:\" in front (answer 2)", () => {
    const d = worker("BTN_RJ_BREAKING_2318_2DEC_VT_CONTROL_TV_BIG_FULL.txt", ["दिल्ली में मुख्यमंत्री भजनलाल शर्मा की केंद्रीय मंत्रियों से मुलाकात", "कई मुद्दों पर हुई चर्चा"]);
    expect(d.rajasthan).toBe(true);
    expect(line1(d)).toBe("#Delhi: दिल्ली में मुख्यमंत्री भजनलाल शर्मा की केंद्रीय मंत्रियों से मुलाकात");
  });
});

describe("2 Dec: a union minister in a Rajasthan setting stays Rajasthan's", () => {
  it("\"प्रदेश\" or a Rajasthan district code", () => {
    expect(worker("btn_rj_breaking_618_bps_22NOV_control_TV_BIG.txt", ["केंद्रीय मंत्री गजेंद्र सिंह शेखावत भाजपा प्रदेश कार्यालय में", "पत्रकारों से मुखातिब हुए केंद्रीय मंत्री शेखावत"]).rajasthan).toBe(true);
    expect(worker("BTN_RAJ_BREAKING_1306_31OCT_NDR_NGR9_BIG.txt", ["मेड़तासिटी : केंद्रीय मंत्री गजेन्द्र सिंह शेखावत की सास सुरज्ञान कंवर बनीं सरपंच", "ददवाड़ा ग्राम पंचायत से सुरज्ञान कंवर हुई विजयी"]).rajasthan).toBe(true);
  });
});

describe("review fixes, 2 Dec 2026: प्रदेश, MJSM, the visarga", () => {
  it("another state's प्रदेश is not Rajasthan's: a TV file on 'उत्तर-प्रदेश' naming Lucknow goes national", () => {
    expect(worker("BTN_RJ_BREAKING_2341_2DEC_VT_CONTROL_TV_BIG.txt", ["उत्तर-प्रदेश में बड़ा हादसा", "लखनऊ में बस पलटी"]).rajasthan).toBe(false);
  });
  it("an ambiguous प्रदेश ('देश-प्रदेश') with no reporter keeps the default and offers #FirstIndiaNews", () => {
    const d = worker("BTN_RJ_BREAKING_2342_2DEC_VT_CONTROL_TV_BIG.txt", ["देश-प्रदेश में शीतलहर का असर", "कई इलाकों में पारा गिरा", "दिल्ली में भी बढ़ी ठंड"]);
    expect(d.rajasthan).toBe(true);
    expect(d.hashtagSuggestions).toContain(`#${BRAND_NATIONAL}`);
  });
  it("…the reporter decides: a Parliament story with 'देश-प्रदेश' is Rajasthan's from the TV desk (offered national), national from the Delhi correspondent", () => {
    const lines = ["लोकसभा में परिसीमन बिल पर चर्चा", "देश-प्रदेश की महिलाओं को मिलेगा फायदा"];
    const tv = worker("BTN_RJ_BREAKING_2345_2DEC_VT_CONTROL_TV_BIG.txt", lines);
    expect(tv.rajasthan).toBe(true);
    expect(tv.hashtagSuggestions).toContain(`#${BRAND_NATIONAL}`);
    expect(worker("btn_rj_breaking_9967_1dec_yn_control_ashvini_big.txt", lines).rajasthan).toBe(false);
  });
  it("a state Meghwal's MJSM post about प्रदेश stays Rajasthan's; the union minister's own post is national", () => {
    expect(worker("btn_rj_breaking_9972_1dec_yn_control_MJSM.txt", ["गोविंद राम मेघवाल की पोस्ट", "प्रदेश के किसानों को लेकर कही बात"]).rajasthan).toBe(true);
    expect(worker("btn_rj_breaking_9973_1dec_yn_control_MJSM.txt", ["केंद्रीय मंत्री अर्जुन राम मेघवाल की पोस्ट", "संविधान दिवस की शुभकामनाएं"]).rajasthan).toBe(false);
  });
  it("'नई दिल्लीः' and a visarga before a later colon lead '#Delhi:'", () => {
    expect(line1(worker("BTN_RJ_BREAKING_2343_2DEC_VT_CONTROL_TV_BIG.txt", ["नई दिल्लीः केंद्रीय कैबिनेट की बैठक आज", "कई अहम फैसले संभव"]))).toBe("#Delhi: केंद्रीय कैबिनेट की बैठक आज");
    expect(line1(worker("BTN_RJ_BREAKING_2344_2DEC_VT_CONTROL_TV_BIG.txt", ["दिल्लीः मंत्री ने कहा: बिल पास होगा", "संसद में चर्चा"]))).toBe("#Delhi: मंत्री ने कहा: बिल पास होगा");
  });
});

describe("4 Dec 2026: national greetings and the outside dateline", () => {
  it("a Rajasthan leader's greeting on a national occasion is #FirstIndiaNews", () => {
    expect(worker("BTN_RJ_BREAKING_6101_4DEC_US_CONTROL_MJSM.txt", ["पीसीसी चीफ गोविन्द सिंह डोटासरा की पोस्ट", "देश की रक्षा एवं सेवा के लिए हमेशा तत्पर रहने वाले भारतीय नौसैनिकों को नौसेना दिवस की हार्दिक बधाई"]).rajasthan).toBe(false);
    expect(worker("BTN_RJ_BREAKING_6117_4DEC_US_CONTROL_MJSM.txt", ["सीएम भजनलाल शर्मा ने किया नमन", "भारत के पूर्व राष्ट्रपति डॉ. राजेंद्र प्रसाद की जयंती पर किया नमन"]).rajasthan).toBe(false);
  });
  it("…but a greeting to Rajasthan, a local body or a Rajasthan place stays Rajasthan's", () => {
    expect(worker("BTN_RJ_BREAKING_2081_1DEC_mh_CONTROL_MJSM.txt", ["सीएम भजनलाल शर्मा ने दी शुभकामनाएं", "समस्त प्रदेशवासियों को पर्व की हार्दिक शुभकामनाएं"]).rajasthan).toBe(true);
    expect(worker("btn_rj_breaking_6089_2dec_us_control_MJSM.txt", ["नेता प्रतिपक्ष टीकाराम जूली की पोस्ट", "उमरैण पंचायत समिति के नवनिर्वाचित प्रधान को बधाई"]).rajasthan).toBe(true);
    expect(worker("BTN_RJ_BREAKING_6120_4DEC_US_CONTROL_MJSM.txt", ["सीएम भजनलाल शर्मा ने दी शुभकामनाएं", "जोधपुर स्थापना दिवस की हार्दिक शुभकामनाएं"]).rajasthan).toBe(true);
  });
  it("a reporter's greeting story stays as it was (the CS's wishes, Rituraj)", () => {
    expect(worker("BTN_RJ_BREAKING_6015_6NOV_US_CONTROL_Rituraj_BIG.txt", ["राज्य निर्वाचन आयुक्त और उनकी टीम को मुख्य सचिव ने दी बधाई", "पंचायत चुनाव सफलतापूर्वक संपन्न कराने पर दी बधाई"]).rajasthan).toBe(true);
  });
  it("a 'दिल्ली' dateline over a Rajasthan place in the headline leads with that place", () => {
    const d = worker("BTN_RJ_BREAKING_6048_4DEC_US_CONTROL_ashvini_dl_big_full.txt", ["दिल्ली", "लोकसभा स्पीकर ओम बिरला कल लाडनूं में अंतरराष्ट्रीय सम्मेलन का करेंगे उद्घाटन", "लोकसभा अध्यक्ष ओम बिरला कल राजस्थान के लाडनूं में रहेंगे"]);
    expect(d.rajasthan).toBe(true);
    expect(line1(d)).toMatch(/^#Didwana: /);
  });
  it("…but a Supreme Court story and a Delhi trip keep '#Delhi:'", () => {
    expect(line1(worker("BTN_RJ_BREAKING_6135_30NOV_US_CONTROL_kumar_Gorav_big.txt", ["दिल्ली", "हिंडौन में नियुक्त तत्कालीन एडीजे को सुप्रीम कोर्ट से बड़ी राहत", "राजस्थान हाईकोर्ट की टिप्पणी हटाने के निर्देश"]))).toMatch(/^#Delhi: /);
    expect(line1(worker("BTN_RJ_BREAKING_6060_20NOV_US_CONTROL_Ashvini_dl_big.txt", ["दिल्ली", "आज चित्तौड़गढ़ सांसद सीपी जोशी दिल्ली दौरे पर", "केंद्रीय मंत्रियों से करेंगे मुलाकात"]))).toMatch(/^#Delhi: /);
  });
});
