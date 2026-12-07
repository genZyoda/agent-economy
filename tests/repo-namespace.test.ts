// The Worker stores repo: namespaces in the form the kit's session-start hook asks for, so a memory saved under a
// repository's own spelling (my_repo, Next.js) is the one the hook loads in that repository.
import test from "node:test";
import assert from "node:assert/strict";
import { slug } from "../kit/hooks/core.ts";
import { canonicalNamespace, repoSlug } from "../worker/src/models/mirror.ts";

const NAMES = ["my_repo", "Next.js", "agent-economy", "My Project", "--x--", "a".repeat(80), "v2.0_beta", "UPPER", "über-app"];

test("the Worker slugs repository names exactly as the session-start hook does", () => {
  for (const name of NAMES) assert.equal(repoSlug(name), slug(name), name);
});

test("only repo: namespaces are rewritten, and a name with nothing left is kept as given", () => {
  assert.equal(canonicalNamespace("repo:my_repo"), "repo:my-repo");
  assert.equal(canonicalNamespace("repo:next.js"), "repo:next-js");
  assert.equal(canonicalNamespace("repo:my-repo"), "repo:my-repo");
  assert.equal(canonicalNamespace("repo:__"), "repo:__");
  for (const name of ["global", "self", "cto", "health-and-habits", "my_dept"]) assert.equal(canonicalNamespace(name), name);
});
