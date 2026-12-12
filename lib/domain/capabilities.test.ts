import { describe, expect, it } from "vitest";
import { CAPABILITIES, CAPABILITY_FOR_MIN_ROLE, ROLE_CAPABILITIES, can, type Grant, type Scope } from "./capabilities";

const event: Scope = { kind: "event", id: "e1" };
const show: Scope = { kind: "show", id: "s1" };
const dept: Scope = { kind: "department", id: "audio" };

describe("capability presets", () => {
  it("owner has every capability; nothing outside the vocabulary is granted anywhere", () => {
    expect([...ROLE_CAPABILITIES.owner].sort()).toEqual([...CAPABILITIES].sort());
    for (const caps of Object.values(ROLE_CAPABILITIES)) for (const c of caps) expect(CAPABILITIES).toContain(c);
  });
  it("viewer and observer cannot read contacts, edit, issue or control; editors cannot control or approve critical changes", () => {
    for (const r of ["viewer", "observer"] as const) for (const c of ["contacts.read", "plan.edit", "plan.issue", "live.control", "members.manage"] as const) expect(ROLE_CAPABILITIES[r]).not.toContain(c);
    expect(ROLE_CAPABILITIES.editor).not.toContain("live.control");
    expect(ROLE_CAPABILITIES.editor).not.toContain("plan.approve_critical");
    expect(ROLE_CAPABILITIES.editor).not.toContain("members.manage");
  });
  it("caller can call but not operate; controller operates; presenter sees only what is theirs", () => {
    expect(ROLE_CAPABILITIES.caller).toContain("live.call");
    expect(ROLE_CAPABILITIES.caller).not.toContain("live.control");
    expect(ROLE_CAPABILITIES.controller).toContain("live.control");
    expect(ROLE_CAPABILITIES.controller).not.toContain("plan.edit");
    expect(ROLE_CAPABILITIES.presenter).toEqual(["presenter.view_own", "ack.give"]);
  });
  it("the existing tier gates map to capabilities their stored roles really hold", () => {
    expect(ROLE_CAPABILITIES.viewer).toContain(CAPABILITY_FOR_MIN_ROLE.viewer);
    expect(ROLE_CAPABILITIES.editor).toContain(CAPABILITY_FOR_MIN_ROLE.editor);
    expect(ROLE_CAPABILITIES.viewer).not.toContain(CAPABILITY_FOR_MIN_ROLE.editor);
    expect(ROLE_CAPABILITIES.editor).not.toContain(CAPABILITY_FOR_MIN_ROLE.owner);
    expect(ROLE_CAPABILITIES.owner).toContain(CAPABILITY_FOR_MIN_ROLE.owner);
  });
});

describe("scoped grants fail closed", () => {
  const grants: Grant[] = [
    { role: "controller", scope: show },
    { role: "viewer", scope: event },
    { role: "editor", scope: dept, only: ["plan.edit"] },
  ];
  it("a grant applies only where it was given (or to a target that names it as an ancestor)", () => {
    expect(can(grants, "live.control", show)).toBe(true);
    expect(can(grants, "live.control", { kind: "show", id: "s2" })).toBe(false); // another show
    expect(can(grants, "live.control", event)).toBe(false); // a show grant does not widen to the event
    expect(can(grants, "plan.read", { kind: "show", id: "s9" }, [event])).toBe(true); // event-level viewer reaches its shows
    expect(can(grants, "plan.read", { kind: "show", id: "s9" })).toBe(false); // without ancestry, fail closed
  });
  it("'only' narrows a preset", () => {
    expect(can(grants, "plan.edit", dept)).toBe(true);
    expect(can(grants, "contacts.read", dept)).toBe(false);
    expect(can(grants, "plan.issue", dept)).toBe(false);
  });
  it("no grants, no capabilities", () => {
    for (const c of CAPABILITIES) expect(can([], c, event)).toBe(false);
  });
});
