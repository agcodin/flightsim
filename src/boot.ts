// The start screen. It is plain HTML in index.html, so it shows before the simulator's code has
// downloaded, and this module fills in the progress and wires up its buttons.
import type { App } from './ui/topbar';

const $ = (id: string) => document.getElementById(id)!;
const start = $('start'), status = $('start-status');
const say = (text: string) => { status.textContent = text; };

type Choice = 'autoland' | 'cessna' | 'takeoff';
let app: App | null = null;
let chosen: Choice | null = null;

async function go() {
  if (!app || !chosen) return;
  const choice = chosen;
  chosen = null;
  if (choice !== 'takeoff') {
    say('Setting up the approach…');
    const err = await app.startChallenge(choice === 'autoland' ? 'autoland' : 'ksfo-28r').catch((e) => String(e.message ?? e));
    if (err) { say(err); return; }
  }
  start.remove();
}

for (const b of start.querySelectorAll<HTMLButtonElement>('[data-go]')) b.onclick = () => {
  chosen = b.dataset.go as Choice;
  for (const x of start.querySelectorAll('[data-go]')) x.classList.toggle('sel', x === b);
  go();
};

async function load() {
  try {
    const { main } = await import('./main');
    app = await main(say);
  } catch (e: any) {
    console.error(e);
    say(`The simulator could not start (${e.message ?? e}). It needs access to Esri's map servers, so check the connection and reload.`);
    return;
  }
  const { aircraft, placement } = app;
  $('start-from').textContent = `${aircraft.name} on runway ${placement.label} at ${placement.airport}, engines running.`;
  say('Ready.');
  // A link to a place, such as ?airport=EGLL, goes straight there.
  if (new URLSearchParams(location.search).has('airport')) chosen = 'takeoff';
  await go();
  // Show the live scene behind the card once its terrain is in.
  const { globe } = app.viewer.scene;
  const reveal = () => start.classList.add('live');
  globe.tileLoadProgressEvent.addEventListener((left: number) => { if (!left) reveal(); });
  setTimeout(reveal, 8000);
}

const gl = document.createElement('canvas');
const phone = matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches;
if (!gl.getContext('webgl2')) {
  start.classList.add('blocked');
  say('This browser has no WebGL 2, which the 3D view needs. Turning on hardware acceleration, or opening the page in a current Chrome, Edge, Firefox or Safari, usually fixes it.');
} else if (phone) {
  start.classList.add('blocked');
  say('The simulator is flown with a keyboard or gamepad and is a large download, so it is best opened on a computer.');
  const b = document.createElement('button');
  b.textContent = 'Load it anyway';
  b.onclick = () => { b.remove(); start.classList.remove('blocked'); load(); };
  status.after(b);
} else load();
