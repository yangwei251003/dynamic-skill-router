import assert from 'node:assert/strict';
import test from 'node:test';
import {continueTaskV5, routeTaskV5} from '../src/advisor-v5.mjs';

const skill = (id, name, description, extras = {}) => ({id, name, description, contentHash:'pin-' + id, ...extras});
const web = skill('site-composer','web-design','Build websites and their production frontend code.');
const word = skill('word-maker','docx','Create and edit Word documents.');
const otherWord = skill('office-kit','office-kit','Create or edit Word documents with the full office suite.');
const slides = skill('presenter','html-speaker-deck','Create HTML slide presentations for a speaker.');
const sheet = skill('workbook','xlsx','Create editable spreadsheet workbooks.',{triggers:['xlsx']});
const pdf = skill('print-maker','pdf','Create PDF files for print.');
const index = {skills:[web,word,otherWord,slides,sheet,pdf]};
const options = {index,host:'codex',runtimeTools:[],capabilityIndex:{capabilities:[]},dryRun:true};
const ids = result => result.skills.map(s => s.id);

test('initial authoring sends a producer per requested purpose while a later stage can find a specialist', () => {
  const first = routeTaskV5('制作一个说明竞赛流程的网页，交付活动日程和演讲者资料的离线 HTML。',options);
  assert.deepEqual(ids(first),[web.id]);
  const phase = continueTaskV5('为演讲者运行 HTML 投影，制作现场演讲者的大屏 HTML 演示。',{...options,routeId:first.routeId,phase:'design'},'skills');
  assert(ids(phase).includes(slides.id));
  assert.equal(phase.routeId,first.routeId);
});

test('multiple requested output formats survive the initial budget, including a format outside the producer profiles', () => {
  const book = routeTaskV5('制作预算工作簿和供居民使用的网页，交付 budget.xlsx 和 index.html。',options);
  assert.deepEqual(new Set(ids(book)),new Set([web.id,sheet.id]));
  const print = routeTaskV5('创建网页，同时制作可编辑 Word 文档并交付一份 PDF 打印材料。',options);
  assert.deepEqual(new Set(ids(print)),new Set([web.id,word.id,pdf.id]));
});

test('named alternatives to one producer are preserved unless the host disabled them', () => {
  const query = '请使用 $word-maker 和 $office-kit 制作可编辑 Word 文档，交付 draft.docx。';
  assert.deepEqual(new Set(ids(routeTaskV5(query,options))),new Set([word.id,otherWord.id]));
  assert(!ids(routeTaskV5(query,{...options,disabledSkillIds:[otherWord.id]})).includes(otherWord.id));
});
