'use strict';
// Names are display labels only; username keys still identify jobs and filters.
const userDisplayNames=Object.freeze({
  mindw:'민동욱',kangjh:'강전휘',kimjh:'김지호',parkyr:'박양렬',parksh:'박수현',
  kimmj:'김민재',leekh:'이건희',leesh:'이승호',choihj:'최형준',chunmei:'메이',
  zuchi:'주치',leejg:'이준규',ahnjm:'안정민',seois:'서인석',kimgy:'김관엽',
  kimhj:'김현주',kimyh:'김유현',leejy:'이지영',yangdj:'양동준',janghj:'장현준',
  chasj:'차상진',choihb:'최한백',kangmk:'강민규',ryujh:'류정환',phdkimjh:'김정환',
  leeki:'이건일',anu:'아누',kimhy:'김하영'
});
const displayUserName=value=>{
  const username=String(value??'');
  return Object.hasOwn(userDisplayNames,username)?`${userDisplayNames[username]}(${username})`:username;
};
