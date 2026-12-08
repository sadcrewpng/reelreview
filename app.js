const notes = [
  {time:'00:12', text:'Убрать паузу, здесь ролик проседает по динамике.', author:'Антон · монтажёр', done:false},
  {time:'00:24', text:'Добавить крупный субтитр: «Вот главная ошибка».', author:'Клиент · сегодня, 14:32', done:false},
  {time:'00:30', text:'Музыка хорошо подходит, оставить как есть.', author:'Клиент · сегодня, 14:35', done:true}
];
const list = document.querySelector('#notesList');
function render(){list.innerHTML=notes.map((n,i)=>`<article class="note"><div class="note-time">${n.time}</div><div><div class="note-text">${n.text}</div><div class="note-author">${n.author}</div></div><div class="note-actions"><button class="tiny ${n.done?'done':''}" data-done="${i}">${n.done?'✓ Готово':'В работу'}</button></div></article>`).join('')}
render();
list.addEventListener('click',e=>{const i=e.target.dataset.done;if(i===undefined)return;notes[i].done=!notes[i].done;render()});
document.querySelector('#addNoteBtn').addEventListener('click',()=>{const time=prompt('Таймкод, например 00:18');if(!time)return;const text=prompt('Что нужно изменить?');if(!text)return;notes.unshift({time,text,author:'Новая правка · только что',done:false});render()});
document.querySelector('#approveBtn').addEventListener('click',e=>{e.currentTarget.textContent='✓ Версия принята';e.currentTarget.style.background='#1e6b49'});
document.querySelector('#shareBtn').addEventListener('click',()=>navigator.clipboard?.writeText(location.href).then(()=>alert('Ссылка скопирована')));
document.querySelector('#timeline').addEventListener('click',e=>{const rect=e.currentTarget.getBoundingClientRect();const pct=(e.clientX-rect.left)/rect.width;document.querySelector('#progress').style.width=`${Math.round(pct*100)}%`});
