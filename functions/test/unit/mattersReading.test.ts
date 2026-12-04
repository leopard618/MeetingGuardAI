/**
 * Audit of December 3: the reader of a contact's own words (reading.ts). Every sentence here is one
 * that the first readers got wrong, or one they must keep getting right.
 */
import { clockTimesIn, freshText, isPlainYes, namesOtherZone, readReply, readWords } from '../../src/matters/reading';

// Thursday, November 12, 2026: Friday is the 13th, Monday the 16th, Tuesday the 17th, Wednesday the 18th
const THU = '2026-11-12';
const FRI = '2026-11-13';
const SAT = '2026-11-14';
const MON = '2026-11-16';
const TUE = '2026-11-17';
const WED = '2026-11-18';

describe('clock times', () => {
  it.each([
    ['Tuesday at 10', ['10:00']],
    ['at 3', ['15:00']],
    ['How about Tuesday at 3:30?', ['15:30']],
    ['Tuesday at 2:00', ['14:00']],
    ['el martes a las 5:00 de la tarde', ['17:00']],
    ['el martes a las 17,30', ['17:30']],
    ['a las 5 y 20', ['17:20']],
    ['a las 5 y media', ['17:30']],
    ['a las 3 menos cuarto', ['14:45']],
    ['Puede ser el próximo viernes a las 12 del día', ['12:00']],
    ['a las 4 de la tarde', ['16:00']],
    ['el lunes a las 10 de la mañana', ['10:00']],
    ['al mediodía', ['12:00']],
    ['at noon', ['12:00']],
    ['09:30', ['09:30']],
    ['07:30', ['07:30']],
    ['7:30', ['19:30']],
    ['8:15', ['08:15']],
    ['15h30', ['15:30']],
    ['3 pm', ['15:00']],
    ['11 a.m.', ['11:00']],
    ['half past 3', ['15:30']],
    ['quarter to 4', ['15:45']],
    ['at ten thirty', ['10:30']],
    ["at 3 o'clock", ['15:00']],
    ['Monday at 10 or at 3', ['10:00', '15:00']],
  ])('%s', (text, times) => {
    expect(clockTimesIn(text)).toEqual(times);
  });

  it.each(['about 2 hours', 'at one point', 'for 30 minutes', '2026-12-07', '7-8 December', 'el 15', 'Tuesday 10', 'room 4'])('"%s" names no clock time', (text) => {
    expect(clockTimesIn(text)).toEqual([]);
  });

  it.each([
    ['I am free Tuesday before 3 pm', null, '15:00'],
    ['el martes hasta las 3 pm', null, '15:00'],
    ['Tuesday after 10', '10:00', null],
    ['a partir de las 4', '16:00', null],
    ['no later than 3', null, '15:00'],
    ['not before 10', '10:00', null],
    ['Tuesday 2-4 pm', '14:00', '16:00'],
    ['Tuesday between 2 and 4 pm', '14:00', '16:00'],
    ['from 9 to 11', '09:00', '11:00'],
    ['8-10 pm', '20:00', '22:00'],
    ['10-2 pm', '10:00', '14:00'],
    ['10-11am', '10:00', '11:00'],
    ['9:00-10:30', '09:00', '10:30'],
    ['de 2 a 4 de la tarde', '14:00', '16:00'],
    ['entre las 2 y las 4', '14:00', '16:00'],
    ['desde las 3 hasta las 5', '15:00', '17:00'],
  ])('a limit, never a time to meet at: %s', (text, from, to) => {
    const words = readWords(text, THU);
    expect([words.from, words.to, words.times]).toEqual([from, to, []]);
  });
});

describe('days', () => {
  it.each([
    ['el martes 24 a las 10', ['2026-11-24']],
    ['Tuesday the 24th at 10 am', ['2026-11-24']],
    ['el martes 17 a las 10', [TUE]],
    ['the 15th', ['2026-11-15']],
    ['el día 15', ['2026-11-15']],
    ['el 20', ['2026-11-20']],
    ['Tuesday next week', [TUE]],
    ['el martes de la próxima semana', [TUE]],
    ['this weekend', [SAT, '2026-11-15']],
    ['Tuesday at 10 may work for me', [TUE]],
    ['Monday, November 16 at 10', [MON]],
    ['tomorrow', [FRI]],
    ['mañana a las 10', [FRI]],
  ])('%s', (text, dates) => {
    expect(readWords(text, THU).dates).toEqual(dates);
  });

  it('a weekday and a day number that do not belong together are no certain day', () => {
    const words = readWords('Tuesday the 25th at 10', THU);
    expect(words.conflict).toBe(true);
    expect(words.dates).toHaveLength(2);
  });

  it('the whole next week, also written "la semana siguiente"', () => {
    for (const text of ['next week', 'la semana siguiente', 'la semana que viene', 'the following week']) {
      const words = readWords(text, THU);
      expect([text, words.period, words.dates[0], words.dates.length]).toEqual([text, true, MON, 7]);
    }
  });

  it('"next Monday" said on a Friday is the coming Monday; "next Friday" said on a Monday has two readings', () => {
    const friday = readWords('What about next Monday?', '2026-12-04');
    expect([friday.dates, friday.twoReadings]).toEqual([['2026-12-07'], []]);
    const monday = readWords('next Friday', '2026-12-07');
    expect([monday.dates, monday.twoReadings]).toEqual([['2026-12-11', '2026-12-18'], [['2026-12-11', '2026-12-18']]]);
    // client test of December 2: said on a Wednesday, this Friday or the next
    expect(readWords('Puede ser el próximo viernes a las 12 del día', '2026-12-02').dates).toEqual(['2026-12-04', '2026-12-11']);
    // two dates written out are two days, never one
    expect(readWords('December 7 or December 14 at 10:00', '2026-12-04').dates).toEqual(['2026-12-07', '2026-12-14']);
  });

  it('a limit on the day', () => {
    expect(readWords('after Wednesday', THU).dates).toEqual(['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22']);
    expect(readWords('a partir del lunes', THU).dates[0]).toBe(MON);
    expect(readWords('before Monday', THU).dates).toEqual([THU, FRI, SAT, '2026-11-15']);
    expect(readWords('by Friday', THU).dates).toEqual([THU, FRI]);
  });
});

describe('what the reply asks for, and what it turns down', () => {
  const read = (text: string) => readReply(text, THU);

  it.each([
    ['Friday at 9 is too early for me, anything later?', [], [FRI], ['09:00']],
    ["I can't do today at 6 pm, could you propose other times?", [], [THU], ['18:00']],
    ['No puedo el lunes a las 9, ¿me propone otras horas?', [], [MON], ['09:00']],
    ['Friday at 9 no longer works for me, can we reschedule?', [], [FRI], ['09:00']],
    ['Tuesday, but not at 10', [TUE], [], ['10:00']],
    ["I can't do Monday or Tuesday.", [], [MON, TUE], []],
    ["I can't do Monday, Tuesday or Wednesday", [], [MON, TUE, WED], []],
    ["I can't do Monday, November 16", [], [MON], []],
    ['El lunes no, el martes', [TUE], [MON], []],
    ['Not Monday, Tuesday', [TUE], [MON], []],
    ['Not Monday, but Friday works', [FRI], [MON], []],
    ['El lunes no puedo; el martes sí', [TUE], [MON], []],
    ['I will not be available tomorrow.\nWhat about next Monday?', [MON], [FRI], []],
    ["Monday doesn't work for me, Tuesday at 10 is fine", [TUE], [MON], []],
    ['No problem, Tuesday at 10 is fine', [TUE], [], []],
    ['Why not Tuesday at 10?', [TUE], [], []],
    // a question that starts with the negative is a wish; the same words as a statement are a refusal
    ["Couldn't we do Tuesday at 10 instead?", [TUE], [], []],
    ["Why don't we meet on Friday?", [FRI], [], []],
    ["Can't we do it on Monday?", [MON], [], []],
    ["I couldn't do Monday", [], [MON], []],
  ])('%s', (text, asked, declinedDates, declinedTimes) => {
    const reading = read(text);
    // a day turned down with its clock time is that one time (declined.slots); a day alone is the whole day
    const slots = reading.declined.slots;
    expect([reading.asked.dates, [...reading.declined.dates, ...slots.map((slot) => slot.date)].sort(), [...reading.declined.times, ...slots.map((slot) => slot.time)]]).toEqual([asked, declinedDates, declinedTimes]);
    if (declinedDates.length > 0 && declinedTimes.length > 0) expect(slots).toHaveLength(declinedDates.length * declinedTimes.length);
  });

  it('an exception leaves its day out', () => {
    const reading = read('Any day except Wednesday');
    expect([reading.asked.dates, reading.declined.dates]).toEqual([[], [WED]]);
    expect(read('Cualquier día menos el lunes').declined.dates).toEqual([MON]);
  });

  it('a part of the day turned down, and a day turned down next to a period', () => {
    expect(read("I can't do mornings.").declined.part).toBe('morning');
    const reading = read('Not Monday. Any other day next week?');
    expect(reading.declined.dates).toEqual([MON]);
    expect(reading.asked.period).toBe(true);
  });

  it('a part of ONE day turned down is that part only; the rest of the day may still do', () => {
    const both = read("I can't do Monday morning, but Monday afternoon works");
    expect([both.asked.dates, both.asked.part, both.declined.dates, both.declined.spans, both.declined.part]).toEqual([[MON], 'afternoon', [], [{ date: MON, from: null, to: '12:00' }], null]);
    expect(read('El lunes por la tarde no puedo').declined.spans).toEqual([{ date: MON, from: '12:00', to: null }]);
    expect(read("I can't do Tuesday before 3 pm").declined).toMatchObject({ dates: [], spans: [{ date: TUE, from: null, to: '15:00' }] });
    // with no day, a part is a part of any day, and a limit leaves its other side open
    expect(read("I can't do mornings.").declined).toMatchObject({ part: 'morning', spans: [] });
    expect(read('No puedo antes de las 3').asked).toMatchObject({ from: '15:00', dates: [], times: [] });
    expect(read("I can't after 5 pm").asked).toMatchObject({ to: '17:00' });
    // a time they ask for says more than a limit they turn down
    expect(read("Tuesday at 10 works, I can't before 9").asked).toMatchObject({ dates: [TUE], times: ['10:00'], from: null });
  });

  it('after a part or a time of one day is turned down, a part or a time with no day of its own is that same day', () => {
    expect(read('Friday morning no, afternoon yes').asked).toMatchObject({ dates: [FRI], part: 'afternoon' });
    expect(read("I can't do Monday morning, but the afternoon works").asked).toMatchObject({ dates: [MON], part: 'afternoon' });
    expect(read('Friday at 9 is too early for me, 11 am works').asked).toMatchObject({ dates: [FRI], times: ['11:00'] });
    // a bare number is never read as a clock time ("2 works" may be the second option)
    expect(read('Friday at 9 is too early for me, 11 works').asked).toMatchObject({ dates: [], times: [] });
    // a whole day turned down is not carried over
    expect(read('Not Monday, 10 am works').asked).toMatchObject({ dates: [], times: ['10:00'] });
    // a day of its own stays
    expect(read("I can't do Monday morning, Tuesday afternoon works").asked).toMatchObject({ dates: [TUE], part: 'afternoon' });
  });

  it('a wish on a day keeps its part, its limit or its "later"', () => {
    expect(read("I can't do 9. Friday afternoon works.").asked).toMatchObject({ dates: [FRI], part: 'afternoon' });
    expect(read('Mejor el lunes por la tarde').asked).toMatchObject({ dates: [MON], part: 'afternoon' });
    expect(read('I am free Tuesday before 3 pm').asked).toMatchObject({ dates: [TUE], to: '15:00', times: [] });
    expect(read('Yes, but can we make it 30 minutes later?').asked.shift).toEqual({ direction: 'later', minutes: 30 });
    expect(read('Could we do it a bit later?').asked.shift).toEqual({ direction: 'later', minutes: null });
    expect(read('Mejor una hora antes').asked.shift).toEqual({ direction: 'earlier', minutes: 60 });
  });

  it('asking for another time on a day does not turn that day down', () => {
    const reading = read('Is there another time on Monday?');
    expect([reading.asked.dates, reading.declined.dates, reading.wantsOther]).toEqual([[MON], [], true]);
  });

  it('a refusal without a day ("none of those work") is known as one', () => {
    for (const text of ['None of those work for me. Any other options?', 'That does not work for me.', 'Neither works for me', 'Ninguna me va bien', 'No puedo, lo siento']) {
      expect([text, read(text).refuses]).toEqual([text, true]);
    }
    expect(read('Tuesday at 10 works.').refuses).toBe(false);
  });

  it('the numbers of offered times, with their direction', () => {
    expect(read('The second one works for me.').ordinals).toEqual({ yes: [2], no: [] });
    expect(read("I can't do the first one, the second works").ordinals).toEqual({ yes: [2], no: [1] });
    expect(read('La última, por favor').ordinals).toEqual({ yes: [-1], no: [] });
    expect(read('La primera no me va bien').ordinals).toEqual({ yes: [], no: [1] });
  });

  it('a clock time said with a doubt is in doubt', () => {
    expect(read('Tuesday at 10 works.').timeInDoubt).toBe(false);
    expect(read('Maybe Tuesday at 10?').timeInDoubt).toBe(true);
    expect(read('Tuesday at 10 if my flight is on time').timeInDoubt).toBe(true);
    expect(read('Monday at 10 am CET').timeInDoubt).toBe(true);
  });

  it('only the new words count, never the quoted email or a legal footer', () => {
    const email = 'Tuesday at 10 works.\n\nOn Thu, Nov 12, 2026 at 9:00 AM Ana wrote:\n> I cannot do Monday. Not before 3 pm.';
    expect(freshText(email)).toBe('Tuesday at 10 works.');
    expect(read(email).turnsDown).toBe(false);
    const footer = 'Monday at 11 is fine.\n\nThis email and any attachments are confidential. If you are not the intended recipient, do not read it.';
    expect(read(footer)).toMatchObject({ turnsDown: false, asked: { dates: [MON], times: ['11:00'] } });
  });
});

describe('another time zone', () => {
  it('codes, "my time" and a place are another zone; the owner\'s own place is not', () => {
    for (const text of ['Monday at 10 am CET', '10 am my time', 'a las 10 hora de Madrid', '3 pm London time', '10:00 GMT+1']) expect([text, namesOtherZone(text, ['Dubai'])]).toEqual([text, true]);
    for (const text of ['Monday at 10 am', '5 PM Dubai time', 'Next time works', 'What time suits you?', 'a la hora de la reunión']) expect([text, namesOtherZone(text, ['Dubai', 'Dubái'])]).toEqual([text, false]);
  });
});

describe('a plain yes', () => {
  it('agreeing words and nothing else', () => {
    for (const yes of ['Confirmo', 'Francisco estoy de acuerdo\n\nSaludos', 'Sí, perfecto, allí estaré.', 'Sí perfecto', 'Ok, see you then', 'Perfect, that works', 'Claro, no hay problema', 'Yes, it works for me.', 'OK']) {
      expect([yes, isPlainYes(yes, THU)]).toEqual([yes, true]);
    }
    expect(isPlainYes('Confirmo\n\nEl mié, 2 dic escribió:\n> el martes a las 10', THU)).toBe(true);
  });

  it('never a refusal, a "but", a condition, a question, a pick or a time of its own', () => {
    for (const no of [
      'Gracias',
      'Thanks!',
      'No puedo, lo siento',
      'Unfortunately I cannot make it',
      'Ok, but Tuesday is better',
      'Perfecto, pero mejor a las 7',
      'Si puedes, llámame',
      'None of them works',
      'Neither works for me',
      'Ninguna me va bien',
      'Ninguno de esos horarios me sirve',
      'Yes, but can we make it 30 minutes later?',
      'OK but a bit later please',
      'Yes. Where will it be?',
      'Sure, what times do you have?',
      'Yes if we can do it online',
      'Sí, pero un poco más tarde',
      'De acuerdo, aunque llegaré tarde',
      'The first one works',
      'Tuesday at 10 works',
      'Nope',
    ]) {
      expect([no, isPlainYes(no, THU)]).toEqual([no, false]);
    }
  });
});
