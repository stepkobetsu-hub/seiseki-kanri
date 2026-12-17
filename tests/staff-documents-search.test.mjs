import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesSearch} from '../assets/js/staff-documents-search.mjs';
test('kana, romaji, width, common kanji and explicit readings',()=>{
 const words=['神領校｜冬休み講習案内','高校ランク表','講師初回登録チェックリスト','中学3年 当面の土曜日について','エクセル','ｶﾀｶﾅ','Word','特殊名称','とくしゅめいしょう'];
 for(const q of ['ふゆやすみ','フユヤスミ','fuyuyasumi','じんりょう','jinryou','しんりょう'.replace('し','じ'),'こうこう','koukou','koko','らんく','ランク','ranku','こうし','koushi','チェッくりすと','chekkurisuto','どようび','doyoubi','ekuseru','カタカナ','katakana','ＷＯＲＤ','tokushumeishou','ふゆやすみ こうしゅう'])assert.ok(matchesSearch(q,words),q);
 assert.equal(matchesSearch('zzzz',words),false);
});
