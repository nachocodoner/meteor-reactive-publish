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
