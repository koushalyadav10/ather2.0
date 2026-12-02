import { describe, it, expect } from "vitest";
import { planCommand } from "../src/sidepanel/localPlanner";

const acts = (s: string) => {
  const p = planCommand(s);
  if (!p.ok) throw new Error(p.error);
  return p.actions;
};

describe("planCommand", () => {
  it("search for X", () => {
    expect(acts("search for bus")).toEqual([
      { type: "TYPE_INTO", target: "search", text: "bus", clear: true },
      { type: "PRESS", key: "Enter" },
    ]);
  });
  it("search X in Y", () => {
    expect(acts("search bus in telemetry")).toEqual([{ type: "TYPE_INTO", target: "telemetry", text: "bus", clear: true }]);
  });
  it("type X in Y", () => {
    expect(acts("type admin in username")).toEqual([{ type: "TYPE_INTO", target: "username", text: "admin" }]);
  });
  it("open a tab", () => {
    expect(acts("open operators tab")).toEqual([{ type: "CLICK_TARGET", target: "operators" }]);
  });
  it("export keeps its verb in the target", () => {
    expect(acts("export telemetry log")).toEqual([{ type: "CLICK_TARGET", target: "export telemetry log" }]);
  });
  it("scroll and press enter", () => {
    expect(acts("scroll down")).toEqual([{ type: "SCROLL", dy: 500 }]);
    expect(acts("press enter")).toEqual([{ type: "PRESS", key: "Enter" }]);
  });
  it("chains steps with then", () => {
    expect(acts("open telemetry then search bus")).toHaveLength(3);
  });
  it("rejects gibberish", () => {
    expect(planCommand("asdf qwer").ok).toBe(false);
  });

  it("handles natural English form-fill phrasings", () => {
    expect(acts("Fill my first name as Koushal.")).toEqual([
      { type: "TYPE_INTO", target: "first name", text: "Koushal", clear: true },
    ]);
    expect(acts('Fill address is "Khalilabad"')).toEqual([
      { type: "TYPE_INTO", target: "address", text: "Khalilabad", clear: true },
    ]);
    expect(acts("Enter Yadav in the last name field.")).toEqual([
      { type: "TYPE_INTO", target: "last name", text: "Yadav" },
    ]);
  });

  it("handles dropdown selection, multi-target choose, and Hinglish commands", () => {
    expect(acts("select state as uttar pradesh")).toEqual([
      { type: "CLICK_TARGET", target: "state" },
      { type: "TYPE", text: "uttar pradesh" },
      { type: "PRESS", key: "Enter" },
    ]);
    expect(acts("Choose Sports and Reading.")).toEqual([
      { type: "CLICK_TARGET", target: "Sports" },
      { type: "CLICK_TARGET", target: "Reading" },
    ]);
    expect(acts("first name mai Koushal bharo phir Sports aur Reading select kro")).toEqual([
      { type: "TYPE_INTO", target: "first name", text: "Koushal", clear: true },
      { type: "CLICK_TARGET", target: "Sports" },
      { type: "CLICK_TARGET", target: "Reading" },
    ]);
    expect(acts("niche scroll kro")).toEqual([{ type: "SCROLL", dy: 500 }]);
  });

  it("supports scroll + readInfo inspection commands locally", () => {
    const p = planCommand("Scroll down and tell me what fields are visible.");
    expect(p.ok).toBe(true);
    if (p.ok) {
      expect(p.readInfo).toBe(true);
      expect(p.actions).toEqual([{ type: "SCROLL", dy: 500 }]);
    }

    const pNum = planCommand("scroll 501");
    expect(pNum.ok).toBe(true);
    if (pNum.ok) {
      expect(pNum.actions).toEqual([{ type: "SCROLL", dy: 501 }]);
    }

    const pNeg = planCommand("scroll -300");
    expect(pNeg.ok).toBe(true);
    if (pNeg.ok) {
      expect(pNeg.actions).toEqual([{ type: "SCROLL", dy: -300 }]);
    }

    const pUp = planCommand("scroll 250 up");
    expect(pUp.ok).toBe(true);
    if (pUp.ok) {
      expect(pUp.actions).toEqual([{ type: "SCROLL", dy: -250 }]);
    }
  });

  it("supports casual shorthand & comma-separated form commands", () => {
    const p1 = planCommand("first name koushal, second name kumar");
    expect(p1.ok).toBe(true);
    if (p1.ok) {
      expect(p1.actions).toEqual([
        { type: "TYPE_INTO", target: "first name", text: "koushal", clear: true },
        { type: "TYPE_INTO", target: "last name", text: "kumar", clear: true },
      ]);
    }

    const p2 = planCommand("select first name koushal, email k@test.com, mobile 9876543210, gender male, hobbies sports, reading, address khalilabad");
    expect(p2.ok).toBe(true);
    if (p2.ok) {
      expect(p2.actions).toEqual([
        { type: "TYPE_INTO", target: "first name", text: "koushal", clear: true },
        { type: "TYPE_INTO", target: "email", text: "k@test.com", clear: true },
        { type: "TYPE_INTO", target: "mobile", text: "9876543210", clear: true },
        { type: "CLICK_TARGET", target: "male" },
        { type: "CLICK_TARGET", target: "sports" },
        { type: "CLICK_TARGET", target: "reading" },
        { type: "TYPE_INTO", target: "address", text: "khalilabad", clear: true },
      ]);
    }
  });

  it("supports spoken Hindi, English, and Hinglish voice commands", () => {
    expect(acts("Mera first name Koushal likho.")).toEqual([
      { type: "TYPE_INTO", target: "first name", text: "Koushal", clear: true },
    ]);
    expect(acts("Address Khalilabad kar do.")).toEqual([
      { type: "TYPE_INTO", target: "address", text: "Khalilabad", clear: true },
    ]);
    expect(acts("Male select karo.")).toEqual([{ type: "CLICK_TARGET", target: "Male" }]);
    expect(acts("Sports aur Reading choose karo.")).toEqual([
      { type: "CLICK_TARGET", target: "Sports" },
      { type: "CLICK_TARGET", target: "Reading" },
    ]);
    expect(acts("Thoda neeche scroll karo.")).toEqual([{ type: "SCROLL", dy: 300 }]);
    expect(acts("Submit button par click karo.")).toEqual([{ type: "CLICK_TARGET", target: "Submit" }]);
  });

  it("handles bare single-word targets, typos, and key:value shorthand", () => {
    expect(acts("male")).toEqual([{ type: "CLICK_TARGET", target: "male" }]);
    expect(acts("sports, reading")).toEqual([
      { type: "CLICK_TARGET", target: "sports" },
      { type: "CLICK_TARGET", target: "reading" },
    ]);
    expect(acts("date of birthd 2005")).toEqual([
      { type: "TYPE_INTO", target: "date of birth", text: "2005", clear: true },
    ]);
    expect(acts("subjets maths")).toEqual([
      { type: "TYPE_INTO", target: "subjects", text: "maths", clear: true },
    ]);
    expect(acts("addres: khalilabad")).toEqual([
      { type: "TYPE_INTO", target: "address", text: "khalilabad", clear: true },
    ]);
    expect(acts("name me Koushal")).toEqual([
      { type: "TYPE_INTO", target: "name", text: "Koushal", clear: true },
    ]);
    expect(acts("moblie 457125")).toEqual([
      { type: "TYPE_INTO", target: "mobile", text: "457125", clear: true },
    ]);
    expect(acts("name Koushal Kumar Yadav")).toEqual([
      { type: "TYPE_INTO", target: "first name", text: "Koushal", clear: true },
      { type: "TYPE_INTO", target: "last name", text: "Kumar Yadav", clear: true },
    ]);
    expect(acts("scroll down little bit")).toEqual([{ type: "SCROLL", dy: 250 }]);
    expect(
      acts(
        "my name is Kaushik Kumar Yadav my email ID is Kaushal Kumar at the rate 9090 gmail.com and gender is male mobile number is 95523 6625 date of birth"
      )
    ).toEqual([
      { type: "TYPE_INTO", target: "first name", text: "Kaushik", clear: true },
      { type: "TYPE_INTO", target: "last name", text: "Kumar Yadav", clear: true },
      { type: "TYPE_INTO", target: "email", text: "kaushalkumar@9090gmail.com", clear: true },
      { type: "CLICK_TARGET", target: "male" },
      { type: "TYPE_INTO", target: "mobile", text: "955236625", clear: true },
    ]);
    expect(acts("Hii tumhara kaam hai fill krna form ko name hai mera koushal kumar yadav")).toEqual([
      { type: "TYPE_INTO", target: "first name", text: "koushal", clear: true },
      { type: "TYPE_INTO", target: "last name", text: "kumar yadav", clear: true },
    ]);
    expect(acts("subject mera maths hai")).toEqual([
      { type: "TYPE_INTO", target: "subjects", text: "maths", clear: true },
    ]);
    expect(acts("hobbies mera sports aur reading hai")).toEqual([
      { type: "CLICK_TARGET", target: "sports" },
      { type: "CLICK_TARGET", target: "reading" },
    ]);
    expect(acts("pager uper kro")).toEqual([{ type: "SCROLL", dy: -500 }]);
    expect(acts("choose file par click karo")).toEqual([{ type: "CLICK_TARGET", target: "choose file" }]);
  });
});