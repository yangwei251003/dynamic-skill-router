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

test('matching Word and PDF outputs do not require a Markdown to PDF converter', () => {
  const markdownPdf = skill('markdown-pdf','pdf-creator','把 Markdown 文档渲染成 PDF。',{triggers:['PDF']});
  const configured = {...options,index:{skills:[word,markdownPdf]}};
  const singleSource = routeTaskV5('排一张可编辑的中文单页领件指引，交付 guide.docx 和相应的 guide.pdf。',configured);
  assert.deepEqual(ids(singleSource),[word.id]);
  const separateSources = routeTaskV5('创建 Word 文档，交付 guide.docx，并从 appendix.md 生成独立的 Markdown 转 PDF 附录。',configured);
  assert.deepEqual(new Set(ids(separateSources)),new Set([word.id,markdownPdf.id]));
});

test('image slide production avoids unrelated editors, converters and unrequested slide packaging', () => {
  const rasterGenerator = skill('raster:imagegen','imagegen','Generate images from prompts.',{triggers:['imagegen']});
  const imageDeck = skill('picture-deck','Image deck composer','使用 imagegen 为每页制作一张图并合成为 .pptx。');
  const deckEditor = skill('deck-editor','pptx','Create and edit PowerPoint decks with slide masters and text boxes.');
  const converter = skill('sample-image2ppt','图片转幻灯片','Convert slide images and screenshots into editable PowerPoint.');
  const configured = {...options,index:{skills:[rasterGenerator,imageDeck,deckEditor,converter]}};
  const scenario = '用 imagegen 为每页单独生成一张幻灯片图像';
  assert.deepEqual(new Set(ids(routeTaskV5(scenario,configured))),new Set([rasterGenerator.id,imageDeck.id]));
  assert.deepEqual(ids(routeTaskV5(scenario + '，只交付五张 PNG，不需要 PPTX。',configured)),[rasterGenerator.id]);
  assert.deepEqual(ids(routeTaskV5('Use imagegen to generate one image per slide. Deliver only PNGs.',configured)),[rasterGenerator.id]);
  const explicit = routeTaskV5(scenario + '，然后使用 $sample-image2ppt 将这些图片转为可编辑 PPT。',configured);
  assert(explicit.skills.some(card=>card.id===converter.id && card.explicit));
  const editableDeck = routeTaskV5('制作可编辑的 PPT，每页不可做成一张图片。',configured);
  assert(!ids(editableDeck).includes(converter.id));
  const fromImages = routeTaskV5('将已有的幻灯片截图还原成可编辑 PPTX。',configured);
  assert.equal(ids(fromImages)[0],converter.id);
  assert(!ids(fromImages).includes(rasterGenerator.id));
});
