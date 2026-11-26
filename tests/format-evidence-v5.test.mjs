import assert from 'node:assert/strict';
import test from 'node:test';
import {retrieveSkillsV5} from '../src/retrieval-v5.mjs';

const index = {skills: [
  {id:'json-canvas', nameZh:'Obsidian JSON Canvas', description:'Create and edit JSON Canvas files (.canvas) with nodes, edges and groups.'},
  {id:'json', description:'Validate and format JSON data.'},
  {id:'field-notes', description:'Write and edit editorial notes.'},
  {id:'cad', nameZh:'文本生成参数化 CAD', description:'Create and inspect STEP parts and assemblies.'},
  {id:'browser', description:'Operate the web browser and capture screenshots.'},
]};
const ids = (query, options) => retrieveSkillsV5(index, query, options).map(skill => skill.id);

test('JSON serialization does not request the JSON Canvas graph format', () => {
  for (const query of ['把这组书目输出为 JSON 数组。','Return a JSON object containing the delivery dates.']) {
    const found = ids(query);
    assert(!found.includes('json-canvas'), query);
    assert(found.includes('json'), query);
  }
  for (const query of [
    '创建 JSON Canvas 文件，连接两个节点。',
    '编辑 Obsidian 的 map.canvas，导出 JSON。',
    '给 Obsidian 制作三张相连的卡片，保留边和坐标，导出 JSON。',
    'Design a board with linked cards in Obsidian. Return editable JSON.',
    '请使用 $json-canvas 输出 JSON。',
  ]) {
    assert(ids(query).includes('json-canvas'), query);
  }
});

test('header declarations and typed columns do not request specialist skills', () => {
  const csv = '导出 CSV，表头为 item,note,qty。第一行的 note 是空字符串。';
  const sql = '生成 SQLite 查询文本。表 items(part TEXT, qty INTEGER)。不同 part 分开汇总。';
  assert(!ids(csv).includes('field-notes'));
  assert(!ids(sql).includes('cad'));
  assert(ids(csv + '同时写一份 field-notes。').includes('field-notes'));
  assert(ids(sql + '另创建 STEP 格式的 CAD 模型。').includes('cad'));
  assert(ids(csv + '请使用 $field-notes。').includes('field-notes'));
  const header = '导出 CSV，列名为 browser,camera。';
  assert(!ids(header).includes('browser'));
  assert(!ids(header + '不要打开浏览器。').includes('browser'));
  assert(ids(header + '请实际打开浏览器展示结果。').includes('browser'));
  assert(ids('请实际打开浏览器展示结果。').includes('browser'));
  assert(!ids('请解释打开浏览器是什么意思。').includes('browser'));
});

test('a named specialist still obeys explicit prohibitions and runtime availability', () => {
  const query = '请使用 $json-canvas 输出 JSON。';
  assert.deepEqual(ids(query + '不得使用任何技能。'), []);
  assert(!ids(query, {disabledSkillIds:['json-canvas']}).includes('json-canvas'));
});
