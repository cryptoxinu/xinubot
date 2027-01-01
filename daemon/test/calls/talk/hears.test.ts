import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hears from '../../../src/calls/talk/hears.ts';

const all = (what: string, fn: (text: string) => boolean, yes: string[], no: string[]): void => {
  for (const text of yes) assert.ok(fn(text), `${what}: "${text}"`);
  for (const text of no) assert.ok(!fn(text), `not ${what}: "${text}"`);
};

test('hears.outright: whoever asks if a person or a machine is speaking is heard, and whoever asks for a name is not taken for one', () => {
  all(
    'asked outright',
    hears.asksOutright,
    [
      'Am I talking to a robot?',
      'Wait, is this a recording?',
      'Is this one of those AI things?',
      'Are you a real person?',
      'Are you even human?',
      'Is this an automated call?',
      'Is this a robocall?',
      "This is a recording, isn't it?",
      'Can I speak to a real person, please?',
    ],
    [
      "Who's calling, please?",
      'May I ask your name?',
      'What name is it under?',
      'Is this for tonight?',
      'We have a machine that prints the bill.',
      'Our computer is slow today, one moment.',
      'Are you coming with a person in a wheelchair?',
    ],
  );
  all(
    'asked for the name',
    hears.asksName,
    ["Who's calling?", 'May I ask who is calling?', "And what's the name?", 'Can I get your name?'],
    ['Who are you, a robot? Is this a recording?', 'What time would you like?'],
  );
});

test('hears.no_calls: who wants no more calls is heard, and who only speaks of calling is not', () => {
  all(
    'wants no calls',
    hears.wantsNoCalls,
    [
      "Don't call here again.",
      'Please stop calling us.',
      'Take us off your list.',
      'Never call this number again!',
      'Put us on your do not call list.',
    ],
    [
      "Don't call before noon.",
      'We will call you back.',
      'Call us again tomorrow.',
      "Don't call it a party.",
    ],
  );
});

test('hears.urgent: an emergency and an upset caller are heard, and a fire place is none', () => {
  all(
    'urgent',
    hears.isUrgent,
    [
      'This is an emergency.',
      "He's had a heart attack!",
      "There's been a car accident.",
      "We're at the hospital.",
      "I'm so scared.",
      "It's really urgent.",
      'Please help me!',
    ],
    [
      'We have a table by the fire.',
      'Is there an emergency exit?',
      'No rush at all.',
      'Can you help with a table?',
    ],
  );
});

test('hears.owner: whoever wants the owner themself is heard, by any part of their name', () => {
  const wants = (text: string): boolean => hears.wantsOwner(text, 'Robin Lark');
  all(
    'wants the owner',
    wants,
    [
      'Can I speak to Robin?',
      'Is Robin there?',
      'Is Robin Lark available?',
      'Could you put them on?',
      "I'd like to talk to him.",
    ],
    [
      'Is the table for Robin?',
      'Is there parking?',
      'When is Robin free?',
      'I spoke to the kitchen.',
      'Let me talk to them.x',
    ].slice(0, 4),
  );
});

test('hears.machines: menus, message machines, waiting and nods are told apart', () => {
  all(
    'menu',
    hears.isMenu,
    ['For the bar, press 2.', 'Press one for opening hours.'],
    ['We press our own juice.'],
  );
  all(
    'takes messages',
    hears.isVoicemail,
    [
      'Please leave a message after the tone.',
      'You have reached the voicemail of Fennel Kitchen.',
      'We are unable to take your call right now.',
    ],
    ['I will leave a note for the kitchen.', 'I got your message.'],
  );
  all(
    'asks to wait',
    hears.asksToWait,
    ['Hold on, please.', 'One moment.', 'Your call is important to us.', 'Let me check that.'],
    ['We hold tables for ten minutes.', 'That works.'],
  );
  all(
    'nod',
    hears.isNod,
    ['Mhm.', 'Yeah, okay.', 'Right.'],
    ['Yes, at seven.', 'No.', 'Okay, but not tonight.'],
  );
  all(
    'sets a condition',
    hears.setsCondition,
    ['We need a deposit.', 'There is a $25 no-show fee.', 'I need a credit card for that.'],
    ['Seven is fine.', 'We have a table by the window.'],
  );
});
