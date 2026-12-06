import assert from "node:assert/strict";
import test from "node:test";

import { OPERATOR_PERMISSION_MATRIX } from "../src/types/operator-permission.js";
import { hasOperatorPermission } from "../src/utils/operator-permissions.js";

test("owner can perform every Phase 5 operational action", () => {
  for (const permission of OPERATOR_PERMISSION_MATRIX.OPERATOR_OWNER) {
    assert.equal(hasOperatorPermission("OPERATOR_OWNER", permission), true);
  }
});

test("manager can manage buses, routes, schedules and trips", () => {
  for (const permission of OPERATOR_PERMISSION_MATRIX.OPERATOR_MANAGER) {
    assert.equal(hasOperatorPermission("OPERATOR_MANAGER", permission), true);
  }
  assert.equal(OPERATOR_PERMISSION_MATRIX.OPERATOR_MANAGER.length, 17);
});

test("counter agent has read-only access to Phase 5 resources", () => {
  assert.deepEqual(OPERATOR_PERMISSION_MATRIX.COUNTER_AGENT, [
    "bus:read", "route:read", "schedule:read", "trip:read",
  ]);
  assert.equal(hasOperatorPermission("COUNTER_AGENT", "trip:create"), false);
  assert.equal(hasOperatorPermission("COUNTER_AGENT", "bus:update"), false);
});
