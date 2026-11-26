// Only positive authoring clauses contribute a requested output. Keep material
// named in a source slot separate from the result of a conversion.
const author = /制作|生成|创建|绘制|导出|交付|另存为|排版|排一份|做(?:一个|一份|一页|一支|一套|成)|编写|设计|输出|\b(?:creat\w*|build|produce|design|draw|deliver|export|render|save as|make|write)\b/iu;
const source = /(?:从|读取|基于|根据|导入|已有|输入的?|提供的?)\s*[^，,。；;]{0,36}?(?=制作|生成|创建|导出|转换|转为|转成|输出)|\b(?:from|using|based on)\s+[^,;。]{0,55}/giu;
const inactive = /(?:不要|不得|禁止|请勿|不必|不可|不能|不许|不用|不做|不需要|无需|切勿|以后|将来)|\b(?:do not|don't|never|must not|cannot|can.t|without|avoid|no need|in future)\b/iu;
const profiles = [
  {key:'word',object:/\bdocx\b|Word\s*文档|\bword document\b/iu,terms:['@document','docx'],
    check:'重开可编辑文档；如有导出版，对照关键文字、分页和裁切。',
    producer:/^(?:docx|documents?)$|\b(?:creat\w*|edit\w*|manipulat\w*)\b.{0,65}\bword documents?\b/iu},
  {key:'web',object:/\bhtml\b|网页|网站|\b(?:webpage|website|web page)\b/iu,terms:['@web','frontend'],
    check:'在实际页面完成用户的主要操作，核对窄屏、键盘与状态变化。',
    producer:/^(?:frontend-design|web-design)$|\b(?:creat\w*|build\w*)\b.{0,55}\b(?:frontend interfaces|front.end interfaces|websites)\b/iu},
  {key:'video',object:/\bmp4\b|动效片|短片|视频|\b(?:videos?|motion graphics)\b/iu,terms:['@video','video'],
    check:'按时间码核对交付的画面和声音；实际播放可用时检查整段。',
    producer:/^(?:video[- ](?:creation[- ]director|editor)|ffmpeg video editor)$|\b(?:creat\w*|produc\w*|edit\w*)\b.{0,42}\bvideos?\b/iu},
  {key:'vector',object:/\bsvg\b|可编辑矢量图|\beditable vector\b/iu,terms:['svg'],
    check:'核对矢量原件的可编辑内容；如有位图，以交付尺寸比较两版。',
    producer:/^(?:svg|vector[- ](?:art|design)|svg[- ](?:design|illustration))$|(?:creat\w*|draw\w*|绘制|制作).{0,36}(?:svg (?:illustrations?|graphics?)|矢量图形)/iu},
];
const imageDeck = /\bimagegen\b|逐页生图|图片(?:型|格式的?)\s*(?:ppt|幻灯片)|(?:每(?:一)?(?:个|张|页)?\s*(?:投影片|幻灯片|页)|每页|逐页|一页).{0,22}(?:生图|一(?:张|幅)(?:完整|全幅|整页)?\s*(?:图|png|jpe?g)|(?:生成|画成|绘成|输出|绘制).{0,8}(?:图|png|jpe?g))|\b(?:image[- ]based slides|one (?:image|png) per slide|(?:draw|generate) each slide as (?:an? )?image)\b/iu;
const slides = /\bpptx?\b|\bslides?\b|幻灯片|投影片|演示文稿/iu;
const existingDeckExport = /(?:现有|已有|附上|附件|提供的).{0,12}(?:pptx?|投影片|幻灯片).{0,35}(?:导出|另存|转成|转换)|\b(?:export|convert)\b.{0,30}\b(?:existing|attached|provided)\b.{0,15}\b(?:slides?|deck|pptx?)\b/iu;

export function artifactPurposes(clauses) {
  const positive = clauses.filter(clause=>!inactive.test(clause)).join('，');
  const outputs = clauses.filter(clause=>!inactive.test(clause) && author.test(clause))
    .map(clause=>clause.replace(source,'')).join('，');
  const selected = profiles.filter(profile=>profile.object.test(outputs));
  const reconstruct = /(?:逆向|还原|重建|转(?:换)?(?:为|成)).{0,24}(?:可编辑|editable)|\b(?:reconstruct|convert)\b.{0,60}\beditable\b/iu.test(positive);
  const drawPages = /(?:逐页生图|生图生成每一页|用\s*imagegen\s*(?:生|画)|generate (?:each|every) slide)/iu.test(positive);
  const createDeck = author.test(positive) || /画成|绘成|直接画|画出|生图/iu.test(positive);
  if (slides.test(positive) && imageDeck.test(positive) && createDeck && !existingDeckExport.test(positive) && (!reconstruct || drawPages)) {
    selected.push({key:'image-slides',terms:['@slides','imagegen'],check:'逐页检查生成图的文字、阅读顺序和跨页一致性。',
      producer:/(?:imagegen|逐页生图).{0,60}(?:每页|一页|per slide|图片格式)|(?:slide images|image[- ]based slides).{0,30}(?:imagegen|generat)/iu});
  }
  return selected;
}

export function artifactRole(doc, purposes) {
  if (!purposes.length) return undefined;
  const title = String(doc.skill.nameZh || doc.skill.name || '').toLowerCase();
  const lead = doc.lead.split(/[。！？!?\n]/u)[0].slice(0,220);
  return purposes.find(profile=>profile.producer.test(title) || profile.producer.test(lead))?.key;
}

export function primaryProducer(doc,role) {
  const name=String(doc.skill.nameZh || doc.skill.name || '').toLowerCase();
  return (role==='video' && /^(?:video[- ]creation[- ]director|video editor)$/u.test(name))
    || (role==='word' && name==='docx') || (role==='web' && name==='frontend-design');
}

// These specializations describe a different *operation*. A file suffix,
// unit or subject on its own does not request that operation.
export function unrequestedSpecialization(doc, purposes, text) {
  const title = String(doc.skill.nameZh || doc.skill.name || doc.skill.id).toLowerCase();
  if (/\bjson[-_ ]canvas\b/u.test(doc.identity) && /\bjson\b/u.test(text)) {
    const canvas = /\bcanvas\b|画布|思维导图|\bmind[- ]?map\b/iu.test(text);
    const board = /\bobsidian\b/iu.test(text) &&
      /白板|关系图|节点|连线|相连的卡片|\b(?:whiteboards?|boards?|graphs?|nodes?|edges?|linked cards?)\b/iu.test(text);
    if (!canvas && !board) return true;
  }
  if (purposes.some(p=>p.key==='image-slides') && /image[-_ ]?(?:2|to)[-_ ]?ppt|图片转.{0,5}(?:ppt|可编辑)/iu.test(title) &&
      !/(?:逆向|还原|重建|转成可编辑|转换为可编辑|reconstruct)/iu.test(text)) return true;
  if (purposes.some(p=>p.key==='vector') && /(?:video|motion|animation)/u.test(title) &&
      !/动画|动效|视频|\b(?:animation|animated|motion|video|mp4)\b/iu.test(text)) return true;
  if (/\bfps[- ]shooter\b/u.test(title) && /\d\s*fps\b/iu.test(text) &&
      !/射击|游戏|\b(?:shooter|games?)\b/iu.test(text)) return true;
  if (purposes.some(p=>p.key==='web') && /^(?:shaders?|webgpu[- ]effects?)$/u.test(title) &&
      !/着色器|渐变|特效|粒子|动效|webgpu|shader|gradient|particle/iu.test(text)) return true;
  if (purposes.some(p=>p.key==='web') && /-to-.*prompts?$/u.test(title) &&
      !/提示词|\bprompts?\b/iu.test(text)) return true;
  const conversion = /(?:^|[-_ ])(?:to|2)[-_ ]?(pptx?|slides?|video)(?:$|[-_ ])/u.exec(title);
  if (conversion && !slides.test(text) && !/视频|\b(?:video|mp4)\b/iu.test(text)) return true;
  return false;
}
