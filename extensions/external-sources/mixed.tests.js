import { Meteor } from 'meteor/meteor';
import { Mongo } from 'meteor/mongo';
import { Tinytest } from 'meteor/tinytest';
import { Random } from 'meteor/random';

const mongo = new Mongo.Collection('mixed_source_mongo');

const external = new Mongo.Collection('mixed_source_external');
Tinytest.addAsync(
  'External sources - replace selector, clear fields and retain Mongo cursor in Minimongo',
  async (test) => {
    const scope = Random.id();
    let sub;
    async function until(fn) {
      const deadline = Date.now() + 5000;
      while (!fn()) {
        if (Date.now() > deadline)
          throw new Error('Mixed publication did not converge');
        await Meteor._sleepForMs(10);
      }
    }
    try {
      await new Promise((resolve, reject) => {
        sub = Meteor.subscribe('mixedSourcesTest', scope, {
          onReady: resolve,
          onStop: reject,
        });
      });
      test.equal(external.findOne(scope), {
        _id: scope,
        previous: true,
        nullable: 'before',
      });
      test.isTrue(!!external.findOne(scope + 'old'));
      test.isTrue(mongo.findOne(scope).native);
      await sub.setData('group', 'second');
      await until(
        () =>
          external.findOne(scope + 'new') && !external.findOne(scope + 'old')
      );
      test.equal(external.findOne(scope), { _id: scope, nullable: null });
      test.isTrue(mongo.findOne(scope).native);
    } finally {
      sub?.stop();
    }
    await until(() => !mongo.findOne(scope) && !external.findOne(scope));
  }
);

const childRows = new Mongo.Collection('external_child_rows');
Tinytest.addAsync(
  'External sources - retired cursor failures preserve the replacement while active failures stop DDP',
  async (test) => {
    async function until(fn) {
      const end = Date.now() + 10000;
      while (!(await fn())) {
        if (Date.now() > end)
          throw new Error('Child failure publication did not settle');
        await Meteor._sleepForMs(10);
      }
    }
    for (const replace of [true, false]) {
      const scope = Random.id();
      let stopped;
      const sub = Meteor.subscribe('externalChildFailure', scope, {
        onStop(error) {
          stopped = error;
        },
      });
      try {
        await until(() => Meteor.callAsync('externalChildReading', scope));
        if (replace) {
          await Meteor.callAsync('externalChildSwitch', scope);
          await until(
            () => sub.ready() && childRows.findOne(scope)?.value === 1
          );
        }
        await Meteor.callAsync('externalChildFail', scope);
        if (replace) {
          await until(() => stopped || childRows.findOne(scope)?.value === 2);
          test.isUndefined(stopped);
          test.equal(childRows.findOne(scope)?.value, 2);
          test.isTrue(sub.ready());
        } else {
          await until(() => stopped);
          test.equal(stopped.error, 'external-read-failed');
        }
      } finally {
        sub.stop();
      }
    }
  }
);
