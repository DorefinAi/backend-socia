"""Unit tests for judge.py's scoring and train_lora.py's pure checks (no GPU, no model, standard library only):

    python -I training\\test_judge.py -v      (from apps/xvideos; any Python 3.10+)

The TS reference numbers below come from scripts/_baseline.mts cover() and src/headline/lines.ts xvSimilarity on the
same pairs (28 Nov 2026), so the Python judge scores exactly as the baseline did. The desk title rule is checked on the
cases inline here and on the vectors the TS builder's tests share (test/fixtures/desk-titles.json, when it exists).
"""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import judge  # noqa: E402

# (real, got, word match, letter match, desk words) as the TS baseline computes them
TS_CASES = [
    ("Gas Tanker Leakage: भामटसर में गैस टैंकर में रिसाव, 2 दमकल मौके पर लेकिन बेअसर",
     "भामटसर में गैस टैंकर से रिसाव, दमकल की गाड़ियां मौके पर", 0.55, 0.63, 11),
    ("रींगस के भेरुजी मोड़ से सरकारी अस्पताल चौराहे तक लगा लंबा जाम, सैंकड़ों वाहन फंसे",
     "रींगस में भेरूजी मोड से अस्पताल चौराहे तक जाम। सैकड़ों वाहन फंसे", 0.75, 0.83, 12),
    ("JDA इंस्पेक्टर ललित कुमार पारीक को हाईकोर्ट से बड़ी राहत", "jda inspector को बडी राहत", 0.38, 0.32, 8),
    ("बड़ा हादसा टला", "", 0.0, 0.0, 3),
    ("", "कुछ भी", 0.0, 0.0, 0),
    ("जयपुर एयरपोर्ट पर कथा वाचक जया किशोरी", "कथा वाचक जया किशोरी पहुंची कोलकाता से जयपुर एयरपोर्ट", 1.0, 0.43, 6),
    ("3 दिवसीय ऋषि मेले का आज से आगाज, गुजरात राज्यपाल Acharya Devvrat का सम्बोधन",
     "ऋषि मेले का आगाज, राज्यपाल आचार्य देवव्रत ने किया संबोधित", 0.44, 0.55, 9),
]

BAR_HEAD = "## हेडलाइन बार (समय के क्रम में)\n"


def prompt_with(bar: list[str], other: str = "(कुछ नहीं)", speech: str = "(नहीं है)") -> str:
    """The parts of xvHeadlinePrompt the judge reads (the instructions above the bar hold numbers of their own)"""
    return ("तुम ... एडिटर हो। लंबाई 50-130 अक्षर, 2 दमकल, 2019 का आदेश\n\n" + BAR_HEAD + ("\n".join(bar) or "(कुछ नहीं पढ़ा गया)")
            + f"\n\n## बाकी स्क्रीन टेक्स्ट\n{other}\n\n## एंकर की शुरुआती लाइनें\n{speech}\n\n"
            "सिर्फ़ यह JSON लौटाओ:\n{\"place_hindi\": \"\", \"headline\": \"...\"}")


def answer(headline: str, district: str = "") -> str:
    return json.dumps({"place_hindi": "", "district_english": district, "state_english": "Rajasthan",
                       "headline": headline, "topic_hashtags": []}, ensure_ascii=False)


class TestBaselineParity(unittest.TestCase):
    def test_word_and_letter_match_equal_the_ts_baseline(self) -> None:
        for real, got, words, letters, n in TS_CASES:
            with self.subTest(real=real[:30]):
                self.assertEqual(judge.word_match(real, got), words)
                self.assertEqual(judge.letter_match(real, got), letters)
                self.assertEqual(len(judge.words(real)), n)

    def test_words(self) -> None:
        # danda splits, nukta dropped, one-letter words and STOP words left out, Latin kept
        sadak, sadak_plain = "सड़क", "सडक"  # सड़क with the nukta as its own mark
        self.assertEqual(judge.words(f"{sadak} पर हादसा।2 की मौत, व JDA"), [sadak_plain, "हादसा", "मौत", "JDA"])

    def test_bada_is_not_a_stop_word_after_the_nukta_goes(self) -> None:
        # The baseline's quirk, kept: its STOP list holds "बड़ा" with the nukta, the text has lost it by then
        self.assertIn("बड़ा", judge.STOP)
        self.assertEqual(judge.words("बड़ा हादसा"), ["बडा", "हादसा"])

    def test_ratio_and_rounding(self) -> None:
        self.assertEqual(judge.ratio("", ""), 1.0)
        self.assertEqual(judge.ratio("abcd", "bcde"), 0.75)
        self.assertEqual(judge.js_round(0.125, 2), 0.13)  # Python's round() would give 0.12
        self.assertEqual(judge.js_round(0.5, 0), 1.0)

    def test_headline_part(self) -> None:
        self.assertEqual(judge.headline_part("जयपुर में बड़ा हादसा | Jaipur News"), "जयपुर में बड़ा हादसा")
        self.assertEqual(judge.headline_part("जयपुर में बड़ा हादसा । Jaipur"), "जयपुर में बड़ा हादसा")
        # A "|" splits without spaces too (the old rule kept "A|B")
        self.assertEqual(judge.headline_part("A|B"), "A")


FIXTURE = Path(__file__).resolve().parent.parent / "test" / "fixtures" / "desk-titles.json"

# (full desk title, headline) as the TS rule cuts them
DESK_TITLES = [
    ("हेडलाइन टेक्स्ट यहां। Jaipur News", "हेडलाइन टेक्स्ट यहां"),
    ("पूर्व CM Ashok Gehlot कर रहे सम्मेलन में सम्बोधित । Jodhpur Visit | Congress Politics",
     "पूर्व CM Ashok Gehlot कर रहे सम्मेलन में सम्बोधित"),
    ("#Jaipur: मुख्य सचिव V Srinivas का हुआ 6 माह का एक्सटेंशन | Rajasthan Government  #FINVideo @RajGovOfficial",
     "मुख्य सचिव V Srinivas का हुआ 6 माह का एक्सटेंशन"),
    ("गौरव चौहान बने प्रधान, Govind Meghwal ने दिखाई ताकत! । Rajasthan Pradhan Chunav 2026",
     "गौरव चौहान बने प्रधान, Govind Meghwal ने दिखाई ताकत!"),
    ("CEO &amp; Editor की बात | X", "CEO & Editor की बात"),
    ("राज्यपाल से की मुलाकात| Rajasthan News", "राज्यपाल से की मुलाकात"),
]


class TestDeskTitleRule(unittest.TestCase):
    def test_inline_cases(self) -> None:
        for full, headline in DESK_TITLES:
            with self.subTest(full=full[:40]):
                self.assertEqual(judge.headline_part(full), headline)

    def test_parts(self) -> None:
        parts = judge.desk_title_parts(DESK_TITLES[2][0])
        self.assertEqual(parts["leadingPlace"], "Jaipur")
        self.assertEqual(parts["tags"], ["Rajasthan Government"])  # the trailing #FINVideo @RajGovOfficial are gone
        self.assertEqual(judge.desk_title_parts(DESK_TITLES[0][0]), {"headline": "हेडलाइन टेक्स्ट यहां", "tags": ["Jaipur News"],
                                                                     "leadingPlace": ""})
        self.assertEqual(judge.desk_title_parts("हेडलाइन | Jaipur || Rajasthan News ।")["tags"], ["Jaipur", "Rajasthan News"])

    def test_steps(self) -> None:
        h = judge.headline_part
        self.assertEqual(h("#BREAKING जयपुर में हादसा | Jaipur"), "BREAKING जयपुर में हादसा")  # leading "#Word " loses "#"
        self.assertEqual(h("जयपुर में हादसा, | Jaipur"), "जयपुर में हादसा")  # trailing ",:;-" stripped
        self.assertEqual(h("क्या हुआ? -: | X"), "क्या हुआ?")  # "?" stays
        self.assertEqual(h('"कोटा" में "खेल" | Kota'), '"कोटा" में "खेल"')  # quotes stay
        self.assertEqual(h("&quot;खेल&quot; &#39;x&#39; &lt;b&gt; &amp;lt; जी"), "\"खेल\" 'x' <b> &lt; जी")  # no double unescape
        self.assertEqual(h("नई  योजना #Tag1 #Tag2"), "नई  योजना")  # a trailing tag run; inner spaces kept
        self.assertEqual(h("योजना #FIN और भी | X"), "योजना #FIN और भी")  # a tag inside is not trailing
        self.assertEqual(h("जयपुर में हादसा"), "जयपुर में हादसा")  # nothing to cut
        self.assertEqual(h(""), "")
        self.assertEqual(h("#Ajmer में फेस्ट | Rajasthan news #FINVideo"), "Ajmer में फेस्ट")  # "#Word" without ":"
        self.assertEqual(h("#Kota : कोचिंग छात्र | Kota News"), "कोचिंग छात्र")  # spaces around the place's ":"
        self.assertEqual(h("Café | X"), "Café")  # NFC (Devanagari nukta letters stay decomposed under NFC)

    def test_shared_vectors_of_the_ts_builder(self) -> None:
        if not FIXTURE.exists():
            self.skipTest(f"{FIXTURE} not written yet (the TS builder's tests write it)")
        cases = json.loads(FIXTURE.read_text(encoding="utf-8"))
        self.assertTrue(cases, "desk-titles.json is empty")
        for c in cases:
            with self.subTest(full=c["full"][:40]):
                self.assertEqual(judge.desk_title_parts(c["full"]),
                                 {"headline": c["headline"], "tags": c["tags"], "leadingPlace": c["leadingPlace"]})


class TestLooped(unittest.TestCase):
    def test_looped(self) -> None:
        ok = answer("पंचायत चुनाव में हंगामा, निर्दलीय उम्मीदवार की गैरमौजूदगी में प्रधान चुने गए", "Bhilwara")
        self.assertFalse(judge.looped(ok))
        self.assertTrue(judge.looped(ok, hit_limit=True))  # ran to max_new_tokens
        # 28 Nov epoch 3: one word over and over
        self.assertTrue(judge.looped('{"headline":"प्रधान पद का निकाय निकाय निकाय निकाय निकाय निका'))
        self.assertFalse(judge.looped("निकाय निकाय निकाय निकाय"))  # 4 in a row is not yet a loop
        # ... and a phrase three times
        self.assertTrue(judge.looped("विकास कॉन्क्लेव में शामिल, कहा विकास कॉन्क्लेव में शामिल, कहा विकास कॉन्क्लेव में"))
        self.assertFalse(judge.looped("विकास कॉन्क्लेव में शामिल, फिर विकास कॉन्क्लेव में"))  # twice is fine
        self.assertFalse(judge.looped(""))


class TestParseAnswer(unittest.TestCase):
    def test_strict_json(self) -> None:
        got, strict = judge.parse_answer(answer("हेडलाइन यहाँ |", "Jaipur"))
        self.assertTrue(strict)
        self.assertEqual(got, {"headline": "हेडलाइन यहाँ", "district": "Jaipur"})

    def test_empty_think_block_is_still_strict(self) -> None:
        got, strict = judge.parse_answer("<think>\n\n</think>\n\n" + answer("हेडलाइन"))
        self.assertTrue(strict)
        self.assertEqual(got["headline"], "हेडलाइन")

    def test_fenced_json_is_recovered_not_strict(self) -> None:
        got, strict = judge.parse_answer("```json\n" + answer("हेडलाइन") + "\n```")
        self.assertFalse(strict)
        self.assertEqual(got["headline"], "हेडलाइन")

    def test_not_an_answer(self) -> None:
        for text in ["", "हेडलाइन", "[1, 2]", '{"headline": ""}', '{"headline": 5}', '{"headline": "x"', "{} {"]:
            with self.subTest(text=text):
                self.assertEqual(judge.parse_answer(text), (None, False))


class TestScoring(unittest.TestCase):
    def test_bar_lines_of_prompt(self) -> None:
        self.assertEqual(judge.bar_lines_of_prompt(prompt_with(["लाइन एक", "लाइन दो"])), ["लाइन एक", "लाइन दो"])
        self.assertEqual(judge.bar_lines_of_prompt(prompt_with([])), [])
        self.assertEqual(judge.bar_lines_of_prompt("no bar here"), [])

    def test_score_one(self) -> None:
        bar = ["मानसरोवर थाना इलाके की घटना", "उधार दिए रुपये मांगे तो भेज दिए नकली नोट"]
        desk = "मानसरोवर थाना इलाके की घटना, उधार दिए रुपये मांगे तो भेज दिए नकली नोट"
        # The answer is a bar line as it stands (marks OCR drops do not matter): a copy
        s = judge.score_one(desk, "Jaipur", prompt_with(bar), answer("मानसरोवर थाना इलाके की घटना", "jaipur"))
        self.assertTrue(s["json_valid"])
        self.assertTrue(s["copied_bar_line"])
        self.assertTrue(s["district_right"])
        self.assertEqual(s["len_got"], len("मानसरोवर थाना इलाके की घटना"))
        self.assertEqual(s["len_desk"], len(desk))
        self.assertEqual(s["word_match"], judge.word_match(desk, "मानसरोवर थाना इलाके की घटना"))
        # The desk's ending names no district: not counted; a new headline is no copy
        s = judge.score_one(desk, "", prompt_with(bar), answer(desk, "Tonk"))
        self.assertIsNone(s["district_right"])
        self.assertFalse(s["copied_bar_line"])
        self.assertEqual(s["word_match"], 1.0)
        # No answer at all: zero, wrong district, raw output kept
        s = judge.score_one(desk, "Jaipur", prompt_with(bar), "मैं नहीं जानता")
        self.assertEqual((s["json_recovered"], s["word_match"], s["district_right"], s["raw"]), (False, 0.0, False, "मैं नहीं जानता"))
        self.assertFalse(s["looped"])

    def test_score_one_cuts_both_headlines_by_the_desk_rule(self) -> None:
        bar = ["कुछ"]
        # The model wrote the desk's ending too ("।" without a space): it does not lower the match
        s = judge.score_one("राज्यपाल से की मुलाकात", "", prompt_with(bar), answer("राज्यपाल से की मुलाकात। Rajasthan News"))
        self.assertEqual((s["word_match"], s["letter_match"]), (1.0, 1.0))
        self.assertEqual(s["got"], "राज्यपाल से की मुलाकात। Rajasthan News")  # shown as written
        # A desk headline still carrying its ending is cut as well
        s = judge.score_one("राज्यपाल से की मुलाकात | Rajasthan News", "", prompt_with(bar), answer("राज्यपाल से की मुलाकात"))
        self.assertEqual(s["letter_match"], 1.0)

    def test_score_one_looped(self) -> None:
        s = judge.score_one("कुछ", "", prompt_with([]), answer("कुछ"), hit_limit=True)
        self.assertTrue(s["looped"])
        self.assertTrue(s["hit_limit"])
        s = judge.score_one("कुछ", "", prompt_with([]), '{"headline": "का का का का का का')
        self.assertTrue(s["looped"])
        self.assertFalse(s["json_recovered"])

    def test_summarize(self) -> None:
        bar = ["एक दो तीन चार"]
        rows = [
            judge.score_one("एक दो तीन चार", "Jaipur", prompt_with(bar), answer("एक दो तीन चार", "Jaipur")),
            judge.score_one("पांच छह सात आठ", "", prompt_with(bar), "```" + answer("पांच छह") + "```"),
            judge.score_one("नौ दस ग्यारह", "Kota", prompt_with(bar), "garbage"),
        ]
        s = judge.summarize(rows)
        self.assertEqual(s["looped"], 0.0)
        looping = judge.score_one("दस", "", prompt_with(bar), answer("दस"), hit_limit=True)
        self.assertEqual(judge.summarize(rows + [looping])["looped"], 0.25)
        self.assertEqual(s["videos"], 3)
        self.assertEqual(s["json_valid"], 0.333)
        self.assertEqual(s["json_recovered"], 0.667)
        self.assertEqual(s["word_match"], 0.5)  # (1 + 0.5 + 0) / 3
        self.assertEqual(s["district_right"], 0.5)
        self.assertEqual(s["district_videos"], 2)
        self.assertEqual(s["copy_rate"], 0.5)  # of the 2 with a headline
        self.assertEqual(s["len_got"], (len("एक दो तीन चार") + len("पांच छह")) / 2)
        self.assertEqual(judge.summarize([]), {"videos": 0})


class TestNumbers(unittest.TestCase):
    def test_numbers(self) -> None:
        n = judge.numbers
        self.assertEqual(n("1,500 लोग, 2 दमकल"), ["1500", "2"])
        self.assertEqual(n("१,५०० लोग और ०५ गाड़ियां"), ["1500", "5"])  # Devanagari digits, leading zero
        self.assertEqual(n("1,50,000 रुपये"), ["150000"])  # Indian grouping
        self.assertEqual(n("2,3 और 4"), ["2", "3", "4"])  # one digit after the comma: two numbers
        self.assertEqual(n("2.5 करोड़, 2019."), ["2.5", "2019"])
        self.assertEqual(n("G20 में 5G, फिर 20"), ["20", "5"])  # each once, in order
        self.assertEqual(n("0 और 00"), ["0"])
        self.assertEqual(n("कोई संख्या नहीं"), [])

    def test_input_text_of_prompt(self) -> None:
        p = prompt_with(["बार में 15 लोग"], other="नेम स्ट्रिप 7", speech="एंकर: 9 घायल")
        text = judge.input_text_of_prompt(p)
        self.assertTrue(text.startswith(BAR_HEAD))
        for inside in ("15 लोग", "नेम स्ट्रिप 7", "9 घायल"):
            self.assertIn(inside, text)
        for outside in ("50-130", "2019", "JSON लौटाओ", "place_hindi"):  # instructions and the JSON template are not input
            self.assertNotIn(outside, text)
        precomposed = p.replace("सिर्फ़", "सिर्फ़")
        self.assertEqual(judge.input_text_of_prompt(precomposed), text)
        # The screen text holding the closing words too: cut at the last one
        tricky = prompt_with(["x"], speech="एंकर बोले\n\nसिर्फ़ यह JSON लौटाओ: 77")
        self.assertIn("77", judge.input_text_of_prompt(tricky))
        self.assertEqual(judge.input_text_of_prompt("no bar 5"), "no bar 5")  # an unknown shape: all of it

    def test_unknown_numbers(self) -> None:
        p = prompt_with(["सड़क हादसे में १५ की मौत, 1,500 लोग पहुंचे"], speech="करीब 3 बजे")
        self.assertEqual(judge.unknown_numbers("हादसे में 15 की मौत, 1500 लोग, 3 बजे", p), [])
        self.assertEqual(judge.unknown_numbers("हादसे में 16 की मौत, 2 दमकल, 2019 से", p), ["16", "2", "2019"])  # the
        # instructions' 2 and 2019 do not count as input
        self.assertEqual(judge.unknown_numbers("कोई संख्या नहीं", p), [])

    def test_score_one_and_summary(self) -> None:
        p = prompt_with(["सड़क हादसे में 15 की मौत"])
        made_up = judge.score_one("हादसे में 15 की मौत", "", p, answer("हादसे में 16 की मौत"))
        right = judge.score_one("हादसे में 15 की मौत", "", p, answer("हादसे में 15 की मौत | 2026 News"))  # tags not read
        none = judge.score_one("हादसे में 15 की मौत", "", p, "garbage")
        self.assertEqual((made_up["unknown_numbers"], right["unknown_numbers"], none["unknown_numbers"]), (["16"], [], []))
        s = judge.summarize([made_up, right, none])
        self.assertEqual((s["unknown_numbers"], s["unknown_numbers_share"]), (1, 0.5))  # of the 2 with a headline


class TestPanchayatAndDistrict(unittest.TestCase):
    def test_word_list_is_the_agreed_one(self) -> None:
        # The TypeScript twin in src/headline carries the same list: change both or neither
        self.assertEqual(judge.PANCHAYAT_WORDS, ("प्रधान", "पंचायत", "सरपंच", "जिला प्रमुख", "निर्विरोध", "उप प्रधान",
                                                 "निकाय चुनाव", "Panchayat", "Pradhan"))

    def test_is_panchayat(self) -> None:
        yes = ["गौरव चौहान बने प्रधान, Govind Meghwal ने दिखाई ताकत!", "ग्राम पंचायतों में मतदान", "सरपंच पद के लिए वोटिंग",
               "जिला प्रमुख चुनाव में भाजपा जीती", "5 वार्ड पंच निर्विरोध", "निकाय चुनाव की तैयारी",
               "Panchayat Election Result: नतीजे घोषित", "Rajasthan Pradhan Chunav 2026"]
        no = ["जयपुर में सड़क हादसा", "SMS Hospital में नई सुविधा", "panchayat in lowercase", "PRADHAN in capitals"]
        for h in yes:
            self.assertTrue(judge.is_panchayat(h), h)
        for h in no:  # a plain, case-sensitive substring match, as the TS twin
            self.assertFalse(judge.is_panchayat(h), h)
        self.assertTrue(judge.is_panchayat("प्रधानमंत्री का दौरा"))  # the substring rule's known catch, documented

    def test_word_match_split(self) -> None:
        p = prompt_with(["x"])
        rows = [judge.score_one("सरपंच पद के लिए वोटिंग", "", p, answer("सरपंच पद के लिए वोटिंग")),
                judge.score_one("पंचायत समिति की बैठक", "", p, answer("कुछ और")),
                judge.score_one("जयपुर में सड़क हादसा", "", p, answer("जयपुर में सड़क हादसा"))]
        self.assertEqual([r["panchayat"] for r in rows], [True, True, False])
        s = judge.summarize(rows)
        self.assertEqual((s["word_match_panchayat"], s["panchayat_videos"], s["word_match_other"], s["other_videos"]),
                         (0.5, 2, 1.0, 1))
        self.assertEqual(s["word_match"], 0.667)  # the overall number is unchanged
        only_other = judge.summarize(rows[2:])
        self.assertEqual((only_other["word_match_panchayat"], only_other["panchayat_videos"]), (None, 0))

    def test_district_result(self) -> None:
        r = judge.district_result
        self.assertEqual(r(True, "jaipur", "Jaipur"), "right")  # case-insensitive
        self.assertEqual(r(True, "", "Jaipur"), "blank")
        self.assertEqual(r(True, "  ", "Jaipur"), "blank")
        self.assertEqual(r(False, "", "Jaipur"), "blank")  # no answer at all: no district given
        self.assertEqual(r(True, "Tonk", "Jaipur"), "wrong")
        self.assertIsNone(r(True, "Tonk", ""))  # the desk's ending names none: not counted

    def test_district_blank_vs_wrong_in_scores(self) -> None:
        p = prompt_with(["x"])
        rows = [judge.score_one("क", "Jaipur", p, answer("क", "JAIPUR")), judge.score_one("ख", "Jaipur", p, answer("ख", "")),
                judge.score_one("ग", "Kota", p, answer("ग", "Bundi")), judge.score_one("घ", "Kota", p, "garbage"),
                judge.score_one("ङ", "", p, answer("ङ", "Tonk"))]
        self.assertEqual([s["district_result"] for s in rows], ["right", "blank", "wrong", "blank", None])
        self.assertEqual([s["district_right"] for s in rows], [True, False, False, False, None])  # unchanged
        s = judge.summarize(rows)
        self.assertEqual((s["district_right"], s["district_blank"], s["district_wrong"], s["district_videos"]),
                         (0.25, 0.5, 0.25, 4))
        none_named = judge.summarize(rows[4:])
        self.assertEqual((none_named["district_right"], none_named["district_blank"], none_named["district_wrong"]),
                         (None, None, None))


class TestSampleAndBest(unittest.TestCase):
    def test_pick_sample_is_fixed_and_in_order(self) -> None:
        rows = [{"id": i} for i in range(100)]
        a = judge.pick_sample(rows, 24, 7)
        self.assertEqual(a, judge.pick_sample(rows, 24, 7))
        self.assertEqual(len(a), 24)
        self.assertEqual([r["id"] for r in a], sorted(r["id"] for r in a))
        self.assertNotEqual(a, judge.pick_sample(rows, 24, 8))
        self.assertEqual(judge.pick_sample(rows[:5], 24, 7), rows[:5])
        # 0 = every test row (the default)
        self.assertEqual(judge.pick_sample(rows, 0, 7), rows)

    def test_row_fields(self) -> None:
        row = {"deskDistrict": "Kota", "messages": [{"role": "user", "content": "P"}, {"role": "assistant", "content": answer("H", "Bundi")}]}
        self.assertEqual(judge.row_fields(row), ("P", "H", "Kota"))
        del row["deskDistrict"]
        self.assertEqual(judge.row_fields(row), ("P", "H", "Bundi"))

    def test_format_table(self) -> None:
        recs = [{"label": "before", "judge": {"word_match": 0.41, "len_desk": 80.0}},
                {"label": "1", "eval_loss": 1.23, "judge": {"word_match": 0.5, "district_right": None}}]
        table = judge.format_table(recs)
        self.assertIn("looped", table)
        self.assertIn("before", table)
        self.assertIn("0.410", table)
        self.assertIn("1.230", table)
        self.assertIn("80.0", table)
        # A failed judge run (judge None) still prints, with its eval_loss
        table = judge.format_table(recs + [{"label": "2", "eval_loss": 0.95, "judge": None, "judge_error": "OOM"}])
        self.assertIn("0.950", table)
        self.assertIn("no judge numbers for: 2", table)

    def test_format_table_new_columns(self) -> None:
        cols = [title for _, title in judge.TABLE_COLS]
        # The old columns stay, in their order
        old = ["words", "letters", "json", "looped", "district", "copy", "len", "eval_loss"]
        self.assertEqual([c for c in cols if c in old], old)
        for new in ("w.panch", "w.other", "d.blank", "d.wrong", "numbers"):
            self.assertIn(new, cols)
        recs = [{"label": "before", "judge": {"word_match": 0.41}},  # an older record: no new keys -> "-"
                {"label": "TEST", "judge": {"word_match": 0.5, "word_match_panchayat": 0.62, "word_match_other": 0.47,
                                            "district_right": 0.7, "district_blank": 0.2, "district_wrong": 0.1,
                                            "unknown_numbers": 7, "len_desk": 80.0}}]
        lines = judge.format_table(recs).splitlines()
        head, before, test = lines[0], lines[2], lines[3]
        self.assertTrue(all(len(l) == len(head) for l in (before, test)))  # columns line up
        cell = lambda line, title: line[: head.index(title) + len(title)].split()[-1]  # noqa: E731
        self.assertEqual([cell(test, t) for t in ("w.panch", "w.other", "d.blank", "d.wrong", "numbers")],
                         ["0.620", "0.470", "0.200", "0.100", "7"])  # a count, not 7.000
        self.assertEqual([cell(before, t) for t in ("w.panch", "numbers", "words")], ["-", "-", "0.410"])
        self.assertEqual(cell(test, "words"), "0.500")

    def test_decoding_settings(self) -> None:
        # A loop stops at 256 tokens (an answer is under 200); production and the Modelfile carry the same two numbers
        self.assertEqual(judge.MAX_NEW_TOKENS, 256)
        self.assertEqual(judge.REPETITION_PENALTY, 1.1)


class TestRecentRepetitionPenalty(unittest.TestCase):
    """Ollama's repeat penalty (last 64 tokens) in place of HF's repetition_penalty (every token, prompt included);
    CPU torch only"""

    @classmethod
    def setUpClass(cls) -> None:
        try:
            import torch
        except ImportError:  # any Python 3.10+ runs the rest of this file
            raise unittest.SkipTest("torch not installed")
        cls.torch = torch

    def test_window_and_arithmetic(self) -> None:
        t = self.torch
        scores = t.tensor([[2.0, -2.0, 1.0, -1.0, 4.0, 0.5]])
        ids = t.tensor([[4, 0, 1, 1, 3]])  # id 4 only outside the last 4 positions
        got = judge.penalize_recent(ids, scores, penalty=2.0, last_n=4)
        # 0 and 1 and 3 are in the window: positive / 2, negative x 2 (1 counted once though it appears twice)
        self.assertEqual(got.tolist(), [[1.0, -4.0, 1.0, -2.0, 4.0, 0.5]])
        self.assertEqual(scores.tolist(), [[2.0, -2.0, 1.0, -1.0, 4.0, 0.5]])  # the input is not changed in place
        # A window larger than the sequence covers it all; last_n 0 changes nothing
        self.assertEqual(judge.penalize_recent(ids, scores, 2.0, 64).tolist(), [[1.0, -4.0, 1.0, -2.0, 2.0, 0.5]])
        self.assertTrue(t.equal(judge.penalize_recent(ids, scores, 2.0, 0), scores))

    def test_matches_hf_on_the_window(self) -> None:
        t = self.torch
        from transformers import RepetitionPenaltyLogitsProcessor

        g = t.Generator().manual_seed(7)
        scores = t.randn(2, 50, generator=g)
        ids = t.randint(0, 50, (2, 200), generator=g)
        ours = judge.penalize_recent(ids, scores.clone(), 1.1, 64)
        hf = RepetitionPenaltyLogitsProcessor(1.1)(ids[:, -64:], scores.clone())  # HF over just the last 64
        self.assertTrue(t.allclose(ours, hf))
        hf_all = RepetitionPenaltyLogitsProcessor(1.1)(ids, scores.clone())  # HF's own: the whole prompt
        self.assertFalse(t.allclose(ours, hf_all))

    def test_processor(self) -> None:
        from transformers import LogitsProcessor, LogitsProcessorList

        proc = judge.recent_repetition_processor()
        self.assertIsInstance(proc, LogitsProcessor)
        t = self.torch
        scores = t.tensor([[1.1, 1.1, 1.1]])
        out = LogitsProcessorList([proc])(t.tensor([[2]]), scores)
        self.assertTrue(t.allclose(out, t.tensor([[1.1, 1.1, 1.0]])))
        self.assertEqual((judge.REPETITION_PENALTY, judge.REPEAT_LAST_N), (1.1, 64))


class TestTrainChecks(unittest.TestCase):
    """train_lora.py's pure checks (importing it loads no torch)"""

    @classmethod
    def setUpClass(cls) -> None:
        import train_lora

        cls.T = train_lora

    def test_gpu_memory_problem(self) -> None:
        gib, total = 1024**3, 23028 * 1024**2  # the RTX 4090 as torch reports it
        self.assertIsNone(self.T.gpu_memory_problem(int(21.5 * gib), total, 0.85))
        busy = self.T.gpu_memory_problem(int(3.3 * gib), total, 0.85)  # 28 Nov: an evaluation held 19.7 GB
        self.assertIsNotNone(busy)
        for name in ("Ollama", "media service", "worker", "nvidia-smi", "3.3 GB free"):
            self.assertIn(name, busy)
        # The ~19 GB floor holds even with a low fraction or no cap
        self.assertIsNotNone(self.T.gpu_memory_problem(int(17 * gib), total, 0.5))
        self.assertIsNotNone(self.T.gpu_memory_problem(int(17 * gib), total, 0))
        self.assertIsNone(self.T.gpu_memory_problem(int(18 * gib), total, 0))  # 18 GiB > 19 GB

    def test_response_part_skips_the_think_block(self) -> None:
        # Qwen3 renders the final assistant turn as "<|im_start|>assistant\n<think>\n\n</think>\n\n" + JSON
        self.assertEqual(self.T.RESPONSE_PART, "<|im_start|>assistant\n<think>\n\n</think>\n\n")
        self.assertEqual(self.T.INSTRUCTION_PART, "<|im_start|>user\n")

    def test_masking_problems(self) -> None:
        good = answer("हेडलाइन", "Jaipur") + "<|im_end|>"
        self.assertEqual(self.T.masking_problems(good), [])
        think = "<think>\n\n</think>\n\n" + good  # what the old response_part learned
        self.assertTrue(any("think block" in p for p in self.T.masking_problems(think)))
        self.assertTrue(any("start with" in p for p in self.T.masking_problems(think)))
        self.assertTrue(any("prompt" in p for p in self.T.masking_problems("<|im_start|>user\n" + good)))
        self.assertEqual(self.T.masking_problems(""), ["no token carries loss"])
        self.assertTrue(any("headline" in p for p in self.T.masking_problems('{"x": 1}')))

    def test_modelfile(self) -> None:
        text = self.T.modelfile_text(r"C:\m\Qwen3-14B.Q4_K_M.gguf")
        self.assertTrue(text.startswith("FROM C:\\m\\Qwen3-14B.Q4_K_M.gguf\n"))
        for line in ("PARAMETER repeat_penalty 1.1", "PARAMETER num_predict 256", "PARAMETER temperature 0.2",
                     "PARAMETER num_ctx 8192", 'PARAMETER stop "<|im_end|>"', 'PARAMETER stop "<|im_start|>"'):
            self.assertIn(line + "\n", text)
        self.assertIn('<|im_start|>assistant\n<think>\n\n</think>\n\n"""', text)  # thinking off, as trained

    def test_pick_gguf(self) -> None:
        sizes = {"Qwen3-14B.F16.gguf": 29, "Qwen3-14B.Q4_K_M.gguf": 9, "Qwen3-14B.Q8_0.gguf": 15, "notes.txt": 1}
        size = lambda p: sizes[p.name]  # noqa: E731
        files = [Path("C:/m") / n for n in sizes]
        self.assertEqual(self.T.pick_gguf(files, size).name, "Qwen3-14B.Q4_K_M.gguf")  # never the largest (the f16)
        self.assertEqual(self.T.pick_gguf([Path("x/model-q4_k_m.GGUF"), Path("x/a.gguf")], lambda p: 1).name,
                         "model-q4_k_m.GGUF")  # any case
        self.assertEqual(self.T.pick_gguf([f for f in files if "Q4" not in f.name], size).name, "Qwen3-14B.Q8_0.gguf")
        self.assertIsNone(self.T.pick_gguf([Path("x/notes.txt")]))
        self.assertIsNone(self.T.pick_gguf([]))

    def test_merge_leftovers(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as d:
            where = Path(d)
            for name in ("model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors",
                         "model.safetensors.index.json", "config.json", "tokenizer.json", "Modelfile", "x.gguf",
                         "adapter_model.safetensors"):
                (where / name).write_text("x")
            self.assertEqual([p.name for p in self.T.merge_leftovers(where)],
                             ["model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors",
                              "model.safetensors.index.json"])
            self.assertEqual(self.T.merge_leftovers(where / "missing"), [])

    def test_adapter_load_problem(self) -> None:
        base = ["base_model.model.model.layers.0.self_attn.q_proj.base_layer.weight"]
        lora = "base_model.model.model.layers.0.self_attn.q_proj.lora_A.default.weight"
        self.assertIsNone(self.T.adapter_load_problem([], base))  # base weights are missing by design
        self.assertIn("LoRA weights missing", self.T.adapter_load_problem([], base + [lora]))
        self.assertIn("unexpected", self.T.adapter_load_problem(["x.lora_B.weight"], []))


if __name__ == "__main__":
    unittest.main()
