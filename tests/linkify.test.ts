import test from "node:test";
import assert from "node:assert/strict";
import { linkParts } from "../web/linkify";

test("links web addresses and leaves sentence punctuation out",()=>{
  assert.deepEqual(linkParts("See here: https://example.com/a/B2. Then go."),[{text:"See here: "},{text:"https://example.com/a/B2",href:"https://example.com/a/B2"},{text:". Then go."}]);
  assert.deepEqual(linkParts("(https://example.com/x)"),[{text:"("},{text:"https://example.com/x",href:"https://example.com/x"},{text:")"}]);
  assert.deepEqual(linkParts("https://en.wikipedia.org/wiki/Foo_(bar)"),[{text:"https://en.wikipedia.org/wiki/Foo_(bar)",href:"https://en.wikipedia.org/wiki/Foo_(bar)"}]);
  assert.deepEqual(linkParts("no links"),[{text:"no links"}]);
});
