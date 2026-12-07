import test from "node:test";
import assert from "node:assert/strict";
import Message from "./Message.js";

test("message idempotency key is unique per sender", () => {
  const index = Message.schema.indexes().find(([keys]) =>
    keys.sender === 1 && keys.clientMessageId === 1
  );

  assert.ok(index, "expected sender + clientMessageId index");
  assert.equal(index[1].unique, true);
  assert.deepEqual(index[1].partialFilterExpression, {
    clientMessageId: { $type: "string" },
  });
});
