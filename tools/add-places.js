// Places that are only in the new app, because the old planner on main is being left as it is.
// Run after build-engine.js, each time engine.html is rebuilt:  node tools/add-places.js next/engine.html
// Running it twice changes nothing. If main ever gains one of these places, take it out of here.
const fs = require('fs');
const file = process.argv[2];
let h = fs.readFileSync(file, 'utf8');
const put = (id, marker, text) => {
  if (h.includes(id)) return;
  if (h.split(marker).length !== 2) throw new Error('expected exactly once: ' + marker.slice(0, 60));
  h = h.replace(marker, () => text + marker);
};
const KAYAK = "zone:'Franz Josef', baseZone:'Franz Josef', types:['paddle'], dist:0, gain:0, actHrs:3, driveFromBase:0.42, hard:false, rec:true, link:'https://okarito.co.nz/kayak-tours/overnight-kayak-adventure/', isNew:false, multiDay:true, multiDayTotal:2, multiDayGroup:'okarito-overnight'";
put("id:'okarito-overnight-1'", "  { id:'okarito-kiwi',",
`  { id:'okarito-overnight-1', coords:[-43.2216,170.1660], name:'Ōkārito Overnight Kayak Day 1: Lagoon → beach camp', ${KAYAK}, multiDayPart:1, campHint:'Ōkārito remote beach', book:true, bookNote:'Ōkārito Kayaks, by phone or email only', notes:'Kayak the lagoon and river channels, then camp on a remote beach. NZ$120 each (Jan 2027), one couple or group of friends a night. Not bookable online: ring 03 753 4014 or email kayaks@okarito.co.nz. You need your own good camping gear and some experience of camping in remote places. Start time and hours depend on the tide and aren’t published, so the 3 hours here is an estimate: ask when to arrive. Leave the van in Ōkārito.' },
  { id:'okarito-overnight-2', coords:[-43.2216,170.1660], name:'Ōkārito Overnight Kayak Day 2: Beach camp → Ōkārito', ${KAYAK}, multiDayPart:2, notes:'Paddle back to the van at Ōkārito. The time depends on the tide, so the 3 hours here is an estimate. DOC says to stay upstream of the wharf building: the flow near the lagoon mouth can be dangerous.' },
  { id:'si-van-return', coords:[-43.5321,172.6362], name:'Return the campervan, Christchurch', zone:'CHC', baseZone:'CHC', types:['scenic'], dist:0, gain:0, actHrs:0.5, driveFromBase:0, hard:false, rec:false, isNew:false, campHint:'not chosen yet', notes:'Due back by 3 PM. The map point is the middle of Christchurch, not the depot, so check the address on the rental agreement. Allow time to refuel, empty the van and clean it.' },
`);
put("id:'remarkables-grand-traverse'", "  { id:'ben-lomond',",
`  { id:'remarkables-grand-traverse', coords:[-45.0540,168.8150], name:'Remarkables Grand Traverse — Double Cone + Single Cone', zone:'Queenstown', baseZone:'Queenstown', types:['climb'], dist:0, gain:0, actHrs:9, driveFromBase:0.75, hard:true, rec:true, link:'https://www.thecrag.com/en/climbing/new-zealand/queenstown/remarkables/route/1014684765', isNew:false, notes:'Alpine rock ridge, grade 2+, no glacier. Mostly exposed scrambling with steep steps. 60 m rope, small rack, long slings; abseils on the way. Guides allow 8–10 hours. Carry all your water. Snow can sit in the descent gully and fresh snow makes it much harder: if there is any, you need axes and crampons or another day. Needs a dry, settled forecast. Check the access road is open.' },
`);
// New campsites go at the end of a region's list: a saved choice is a position in it
const end = (zone, text) => {
  if (h.includes(text)) return;
  const a = h.indexOf(`\n  '${zone}': [\n    { name:`), b = h.indexOf('\n  ],', a);
  if (a < 0 || b < 0) throw new Error('no campsite list for ' + zone);
  h = h.slice(0, b) + '\n' + text + h.slice(b);
};
end('Franz Josef', "    { name:'Ōkārito remote beach (walk-in: by kayak only)', coords:[-43.2216,170.1660], link:'https://okarito.co.nz/kayak-tours/overnight-kayak-adventure/', type:'doc-standard', selfContainedOnly:false },");
end('CHC', "    { name:'Somewhere to stay in Christchurch (not chosen yet)', type:'lodging', selfContainedOnly:false },");
end('Takaka', "    { name:'Hangdog Camp, Paines Ford (climbers’ camp)', coords:[-40.8831,172.8107], link:'https://nzcamping.com/camp-directory/camp-listing/south-island/tasman-nelson/hangdog/', type:'holiday-park', selfContainedOnly:false },");
fs.writeFileSync(file, h);
console.log('places added to', file);
