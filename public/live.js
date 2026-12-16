// Спільний код: живе підключення + анімований рейтинг відділів
// Усі тексти сайту (змінюються в /admin)
const TEXTS = [
  ['step1', 'Назва кроку 1', 'Ваш відділ'],
  ['step2', 'Назва кроку 2', 'Голосування'],
  ['ownTitle', 'Крок 1: заголовок', 'Спершу: з якого ви відділу?'],
  ['ownAlert', 'Крок 1: червона плашка', 'Увага! Спочатку оберіть свій відділ'],
  ['ownNote', 'Крок 1: під червоною плашкою', 'Це ще не голос'],
  ['ownSub', 'Крок 1: підказка', 'Вкажіть, де ви працюєте.'],
  ['ownDone', 'Повідомлення після кроку 1', 'Готово! Тепер оберіть відділ, за який голосуєте'],
  ['ownLabel', 'Рядок «ваш відділ»', 'Ваш відділ: {відділ}'],
  ['ownChange', 'Кнопка зміни свого відділу', 'Змінити'],
  ['ownMark', 'Позначка на своєму відділі', 'Ваш відділ'],
  ['pickTitle', 'Крок 2: заголовок', 'За який відділ голосуєте?'],
  ['pickSub', 'Підказка під заголовком', 'Натисніть на назву відділу, за який голосуєте. Проголосувати можна лише один раз.'],
  ['search', 'Поле пошуку', 'Пошук відділу…'],
  ['confirm', 'Питання перед голосом', 'Віддати голос за відділ «{відділ}»? Змінити вибір буде неможливо.'],
  ['yes', 'Кнопка підтвердження', 'Так, голосую'],
  ['no', 'Кнопка скасування', 'Скасувати'],
  ['thanks', 'Повідомлення після голосу', 'Дякуємо! Ваш голос за відділ: {відділ}'],
  ['already', 'Якщо людина вже голосувала', 'Ви вже проголосували за відділ: {відділ}'],
  ['mine', 'Позначка на обраному відділі', '✓ Ваш голос'],
  ['closed', 'Коли голосування завершено', 'Голосування завершено. Дякуємо всім!'],
  ['rankTitle', 'Заголовок рейтингу', 'Рейтинг відділів'],
  ['rankSub', 'Підпис під рейтингом', 'Оновлюється наживо'],
  ['total', 'Слово перед кількістю', 'Усього'],
  ['v1', 'Слово для 1, 21, 31…', 'голос'],
  ['v2', 'Слово для 2–4, 22–24…', 'голоси'],
  ['v5', 'Слово для 0, 5–20…', 'голосів'],
  ['live', 'Статус «наживо»', 'Наживо'],
  ['reconnect', 'Статус при втраті зв\'язку', 'Перепідключення…'],
  ['tvWinner', 'ТВ: підпис над переможцем', '🏆 Переможець'],
  ['tvEnded', 'ТВ: коли голосування завершено', 'Голосування завершено'],
  ['tvVote', 'ТВ: підпис під QR-кодом', 'Скануй і голосуй'],
  ['tvFull', 'ТВ: кнопка на весь екран', '⛶ На весь екран'],
];
const TEXT_DEF = Object.fromEntries(TEXTS.map(([k, , d]) => [k, d]));
let TX = {};
function T(k) { const v = TX[k]; return (typeof v === 'string' && v.trim()) ? v : TEXT_DEF[k]; }
function fill(t, name) { return t.split('{відділ}').join(name); }
function applyTexts(texts) {
  TX = texts || {};
  document.querySelectorAll('[data-t]').forEach(e => { e.textContent = T(e.dataset.t); });
  document.querySelectorAll('[data-tp]').forEach(e => { e.placeholder = T(e.dataset.tp); });
  document.documentElement.style.setProperty('--mine', JSON.stringify(T('mine')));
}
function plural(n) {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return T('v1');
  if (a >= 2 && a <= 4 && (b < 10 || b >= 20)) return T('v2');
  return T('v5');
}

function connectLive(onState, onStatus) {
  let es;
  function open() {
    es = new EventSource('/api/stream');
    es.onopen = () => onStatus && onStatus(true);
    es.onmessage = e => { try { onState(JSON.parse(e.data)); } catch (_) {} };
    es.onerror = () => { onStatus && onStatus(false); };
  }
  open();
  // запасний варіант, якщо проксі ріже SSE
  setInterval(() => {
    if (es.readyState === 2) open();
  }, 5000);
}

function makeRanking(container, totalEl) {
  const rows = new Map(); // id -> {el, fill, cnt, last}
  return function render(state) {
    const list = state.ranking;
    const max = Math.max(1, ...list.map(r => r.votes));
    if (!list.length) { container.innerHTML = '<div class="empty">Відділів ще немає</div>'; rows.clear(); return; }
    container.querySelector('.empty')?.remove();

    // FLIP: запам'ятати старі позиції
    const before = new Map();
    rows.forEach((r, k) => before.set(k, r.el.getBoundingClientRect().top));

    const seen = new Set();
    // місця з урахуванням нічиї
    let place = 0, prev = null;
    list.forEach((item, i) => {
      place = i + 1;
      seen.add(item.id);
      let r = rows.get(item.id);
      if (!r) {
        const el = document.createElement('div');
        el.className = 'row';
        el.innerHTML = '<div class="place"></div><div><div class="name"></div><div class="bar"><div class="fill"></div></div></div><div class="count"><span></span><small></small></div>';
        r = { el, placeEl: el.querySelector('.place'), fill: el.querySelector('.fill'), cnt: el.querySelector('.count span'), lbl: el.querySelector('.count small'), last: -1 };
        rows.set(item.id, r);
      }
      r.el.querySelector('.name').textContent = item.dept;
      container.appendChild(r.el); // переставляє в потрібний порядок
      r.el.className = 'row' + (item.votes > 0 && place <= 3 ? ' p' + place : '');
      r.placeEl.textContent = place;
      requestAnimationFrame(() => { r.fill.style.width = (item.votes / max * 100) + '%'; });
      if (r.last !== item.votes) {
        r.cnt.textContent = item.votes;
        r.lbl.textContent = plural(item.votes);
        if (r.last >= 0 && item.votes > r.last) { r.cnt.classList.remove('bump'); void r.cnt.offsetWidth; r.cnt.classList.add('bump'); }
        r.last = item.votes;
      }
    });
    rows.forEach((r, k) => { if (!seen.has(k)) { r.el.remove(); rows.delete(k); } });

    // FLIP: анімувати переміщення
    rows.forEach((r, k) => {
      if (!before.has(k)) return;
      const dy = before.get(k) - r.el.getBoundingClientRect().top;
      if (dy) {
        r.el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }], { duration: 600, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    });

    if (totalEl) totalEl.textContent = `${T('total')}: ${state.total} ${plural(state.total)}`;
  };
}

function makeColumns(box){
  const cols=new Map();
  const render=function(list){ // [{id,dept,votes}] вже відсортовано
    if(!list.length){box.innerHTML='<div class="tvempty">Відділів ще немає</div>';cols.clear();return}
    box.querySelector('.tvempty')?.remove();
    const max=Math.max(1,...list.map(x=>x.votes));
    const before=new Map();cols.forEach((c,k)=>before.set(k,c.el.getBoundingClientRect().left));
    let place=0,prev=null;const seen=new Set();
    list.forEach((it,i)=>{
      place=i+1;
      seen.add(it.id);
      let c=cols.get(it.id);
      if(!c){
        const el=document.createElement('div');
        el.innerHTML='<div class="area"><div class="num"></div><div class="pillar"></div></div><div class="lab"><div class="plc"></div><div class="nm"></div></div>';
        c={el,num:el.querySelector('.num'),pil:el.querySelector('.pillar'),plc:el.querySelector('.plc'),nm:el.querySelector('.nm'),last:-1};
        cols.set(it.id,c);
      }
      c.nm.textContent=it.dept;
      box.appendChild(c.el);
      c.el.className='col'+(it.votes>0&&place<=3?' p'+place:'');
      c.plc.textContent=place;
      const h=(it.votes/max*82)+'%';requestAnimationFrame(()=>{c.pil.style.height=h});
      if(c.last!==it.votes){
        c.num.textContent=it.votes;
        if(c.last>=0&&it.votes>c.last){c.num.classList.remove('bump');void c.num.offsetWidth;c.num.classList.add('bump')}
        c.last=it.votes;
      }
    });
    cols.forEach((c,k)=>{if(!seen.has(k)){c.el.remove();cols.delete(k)}});

    cols.forEach((c,k)=>{
      if(!before.has(k))return;
      const dx=before.get(k)-c.el.getBoundingClientRect().left;
      if(dx&&c.el.animate&&!matchMedia('(prefers-reduced-motion:reduce)').matches)
        c.el.animate([{transform:`translateX(${dx}px)`},{transform:'none'}],{duration:700,easing:'cubic-bezier(.2,.8,.2,1)'});
    });
    fitAll();
  };
  function fitAll(){
    const list=[...cols.values()];if(!list.length)return;
    list.forEach(c=>{c.nm.style.fontSize=''});
    let fs=parseFloat(getComputedStyle(list[0].nm).fontSize);
    const probe=document.createElement('span');probe.style.cssText='position:absolute;visibility:hidden;white-space:nowrap;font:inherit';
    // один розмір шрифту для всіх: найдовше слово має влізти у ширину стовпчика
    const fits=()=>list.every(c=>{c.nm.appendChild(probe);const ok=c.nm.textContent.replace(probe.textContent,'').split(/\s+/).every(w=>{probe.textContent=w;return probe.offsetWidth<=c.nm.clientWidth});probe.textContent='';probe.remove();return ok});
    while(fs>11&&!fits()){fs-=1;list.forEach(c=>{c.nm.style.fontSize=fs+'px'})}
  }
  addEventListener('resize',fitAll);
  return render;
}
