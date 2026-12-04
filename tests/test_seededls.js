"use strict";

var SeededLocalStorage = require('../lib/seededls.js');
var Promise = require('es6-promise').Promise;

/** A JSONLocalStorage, as the wrapper is given: objects in and out */
function MockBacking() {
    this.obj = {};

    this.removeItem = function (key) {
        return delete this.obj[key];
    };

    this.getItem = function (key) {
        var value = this.obj[key];
        return typeof value === 'undefined' ? null : value;
    };

    this.setItem = function (key, value) {
        this.obj[key] = value;
        return value;
    };

    this.listItems = function () {
        return Object.keys(this.obj);
    };
}

/**
  * As much of ajaxApi as the wrapper uses: whether this build has a bundle,
  * and reading a file out of it. 'reads' counts what it was asked for, so a
  * test can tell a cached read from a fresh one.
  */
function MockAjaxApi(bundle, seeded) {
    this.reads = [];

    this.isSeeded = function () {
        return seeded === undefined ? true : seeded;
    };

    this.contentUrl = function (uri) {
        return uri;
    };

    this.getJson = function (uri) {
        this.reads.push(uri);
        if (!bundle.hasOwnProperty(uri)) {
            return Promise.reject(new Error("No such file " + uri));
        }
        // A copy, as a fresh parse of the file would be
        return Promise.resolve(JSON.parse(JSON.stringify(bundle[uri])));
    };
}

/** A lecture as @@quizdb-tutorial-dump writes one */
function dumpLecture(settings) {
    return {
        uri: 'ut:seedlec0',
        title: 'Overview',
        next_uri: 'ut:seedlec1',
        slide_uri: 'http://nohost/lec0/slide-html',
        review_uri: 'http://nohost/lec0/quizdb-review-ugqn',
        questions: [
            {uri: 'ut:question0', _type: 'historical', chosen: 20, correct: 10, online_only: false},
        ],
        settings: settings || { hist_sel: '1' },
    };
}

module.exports.test_setLectureStoresTheStudentsStateAlone = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({ 'ut:seedlec0': dumpLecture() }),
        ls = new SeededLocalStorage(backing, aa);

    // A lecture as the drill has it: the bundle's content, the student's
    // answers and the settings they are drilling under
    ls.setLecture('ut:seedlec0', Object.assign({}, dumpLecture(), {
        answerQueue: [{ uri: 'ut:question0', answer_time: 1792403615 }],
        settings: { hist_sel: '1', grade_nmin: '8' },
        root_sha: 'ut-root-sha',
    }));

    // What the app already has is not kept: no questions, title, uris
    test.deepEqual(Object.keys(backing.getItem('ut:seedlec0')).sort(), [
        'answerQueue',
        'root_sha',
        'settings',
    ]);
    test.equal(aa.reads.length, 0, 'storing one reads nothing');
    test.done();
};

module.exports.test_getLectureReadsTheContentBack = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({ 'ut:seedlec0': dumpLecture() }),
        ls = new SeededLocalStorage(backing, aa);

    backing.setItem('ut:seedlec0', {
        answerQueue: [{ uri: 'ut:question0', answer_time: 1792403615 }],
        settings: { grade_nmin: '8' },
    });

    return ls.getLecture('ut:seedlec0').then(function (lec) {
        // The bundle's content...
        test.equal(lec.title, 'Overview');
        test.equal(lec.next_uri, 'ut:seedlec1');
        test.deepEqual(lec.questions, dumpLecture().questions);
        // ...over the student's state
        test.equal(lec.answerQueue.length, 1);
        test.deepEqual(aa.reads, ['ut:seedlec0']);
        test.done();
    });
};

module.exports.test_lecturesComeBackInTheShapeALectureHas = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({ 'ut:seedlec0': { title: 'Overview' } }),
        ls = new SeededLocalStorage(backing, aa);

    // Not much of a record, and a bundled lecture with no questions listed
    // for it either - a hist_sel one dumped before the dump listed them
    backing.setItem('ut:seedlec0', {});
    backing.setItem('_subscriptions', { children: [] });

    // What was stored, with no content read for it
    return ls.getLecture('ut:seedlec0', { skipQuestions: true }).then(function (lec) {
        test.deepEqual(lec, {
            uri: 'ut:seedlec0',
            answerQueue: [],
            questions: [],
        });
        test.deepEqual(aa.reads, []);

        // Nothing stored at all, for a caller that allows that
        return ls.getLecture('ut:seedlec1', { missingOkay: true });
    }).then(function (lec) {
        test.deepEqual(lec, {
            uri: 'ut:seedlec1',
            answerQueue: [],
            questions: [],
        });

        // ...and with the content, whatever the content itself left out
        return ls.getLecture('ut:seedlec0');
    }).then(function (lec) {
        test.equal(lec.title, 'Overview');
        test.deepEqual(lec.answerQueue, []);
        test.deepEqual(lec.questions, []);
        test.equal(lec.uri, 'ut:seedlec0');
        test.done();
    });
};

module.exports.test_getLectureNamesNoLecture = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({}),
        ls = new SeededLocalStorage(backing, aa);

    // Rejects rather than throwing, so a caller has one place to catch
    return ls.getLecture(null)['catch'](function (err) {
        test.equal(err.message, 'No lecture selected');
        test.done();
    });
};

module.exports.test_getLectureContentWinsOverWhatWasStored = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({ 'ut:seedlec0': dumpLecture() }),
        ls = new SeededLocalStorage(backing, aa);

    // What an install from before this build was left holding
    backing.setItem('ut:seedlec0', {
        title: 'Overview (old)',
        questions: [],
        settings: { hist_sel: '0' },
        answerQueue: [],
    });

    return ls.getLecture('ut:seedlec0').then(function (lec) {
        test.equal(lec.title, 'Overview');
        test.equal(lec.questions.length, 1);
        // The lecture's own hist_sel, not the one a sync wrote over it
        test.equal(lec.settings.hist_sel, '1');
        test.done();
    });
};

module.exports.test_getLectureSettingsPrecedence = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({ 'ut:seedlec0': dumpLecture() }),
        ls = new SeededLocalStorage(backing, aa);

    backing.setItem('ut:seedlec0', {
        answerQueue: [],
        settings: { grade_nmin: '8', hist_sel: '0' },
    });

    // What registration drew for this student, as quizlib stores it
    backing.setItem('_student_registration', { settings: {
        grade_nmin: '4',
        iaa_type: 'adaptive',
        hist_sel: '0.5',
    } });

    // Registration's, then what a sync confirmed, then the lecture's own
    return ls.getLecture('ut:seedlec0').then(function (lec) {
        test.deepEqual(lec.settings, {
            iaa_type: 'adaptive',  // Only registration said anything
            grade_nmin: '8',       // A sync has since confirmed another
            hist_sel: '1',         // ...and this one is the lecture's to say
        });
        test.done();
    });
};

module.exports.test_getLectureWithoutTheLectureStated = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({ 'ut:seedlec0': dumpLecture({}) }),
        ls = new SeededLocalStorage(backing, aa);

    backing.setItem('ut:seedlec0', { answerQueue: [], settings: {} });
    backing.setItem('_student_registration', { settings: { hist_sel: '0.5' } });

    // The dump states hist_sel only where the lecture does, so this one has
    // no opinion and the student's stands
    return ls.getLecture('ut:seedlec0').then(function (lec) {
        test.equal(lec.settings.hist_sel, '0.5');
        test.done();
    });
};

module.exports.test_getLectureNothingStored = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({ 'ut:seedlec0': dumpLecture() }),
        ls = new SeededLocalStorage(backing, aa);

    // Nothing stored and no table to have listed it: a first run that hasn't
    // synced yet, rather than a lecture that doesn't exist
    return ls.getLecture('ut:seedlec0')['catch'](function (err) {
        test.equal(err.message, 'Subscriptions not yet downloaded');

        backing.setItem('_subscriptions', { children: [] });
        return ls.getLecture('ut:seedlec0')['catch'](function (err) {
            test.equal(err.message, 'Unknown lecture: ut:seedlec0');

            // Either way, no content was read for a lecture we hold nothing of
            test.deepEqual(aa.reads, []);
            test.done();
        });
    });
};

module.exports.test_contentIsReadOncePerLecture = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({
            'ut:seedlec0': dumpLecture(),
            'ut:seedlec1': dumpLecture(),
        }),
        ls = new SeededLocalStorage(backing, aa);

    backing.setItem('ut:seedlec0', { answerQueue: [] });
    backing.setItem('ut:seedlec1', { answerQueue: [] });

    return ls.getLecture('ut:seedlec0').then(function () {
        return ls.getLecture('ut:seedlec0');
    }).then(function () {
        // Drilling one lecture doesn't read it again every question
        test.deepEqual(aa.reads, ['ut:seedlec0']);

        // ...but only the one is kept: a tutorial's worth of question
        // listings is a lot to hold on a phone
        return ls.getLecture('ut:seedlec1');
    }).then(function () {
        return ls.getLecture('ut:seedlec0');
    }).then(function () {
        test.deepEqual(aa.reads, ['ut:seedlec0', 'ut:seedlec1', 'ut:seedlec0']);
        test.done();
    });
};

module.exports.test_aFailedReadIsNotKept = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({}),
        ls = new SeededLocalStorage(backing, aa);

    backing.setItem('ut:seedlec0', { answerQueue: [] });

    return ls.getLecture('ut:seedlec0')['catch'](function (err) {
        test.ok(err.message.indexOf('No such file') > -1);

        // Tried again rather than handing back the same failure for ever
        return ls.getLecture('ut:seedlec0')['catch'](function () {
            test.deepEqual(aa.reads, ['ut:seedlec0', 'ut:seedlec0']);
            test.done();
        });
    });
};

module.exports.test_withoutABundleEverythingIsPassedThrough = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({}, false),
        ls = new SeededLocalStorage(backing, aa),
        lecture = Object.assign({}, dumpLecture(), { answerQueue: [] });

    // No bundle, so local storage is the only copy of the content there is
    ls.setLecture('ut:lecture0', lecture);
    test.deepEqual(backing.getItem('ut:lecture0'), lecture);

    return ls.getLecture('ut:lecture0').then(function (lec) {
        // ...and it comes back as it went in, nothing read for it
        test.deepEqual(lec, lecture);
        test.deepEqual(aa.reads, []);
        test.done();
    });
};

module.exports.test_everythingElseIsStorage = function (test) {
    var backing = new MockBacking(),
        aa = new MockAjaxApi({}),
        ls = new SeededLocalStorage(backing, aa);

    // Nothing but a lecture is any of this wrapper's business
    ls.setItem('_subscriptions', { children: [{ title: 'UT tutorial' }] });
    ls.setItem('_student_registration', { uuid: 'ut-uuid' });

    test.deepEqual(ls.listItems().sort(), ['_student_registration', '_subscriptions']);
    test.deepEqual(ls.getItem('_subscriptions'), { children: [{ title: 'UT tutorial' }] });
    test.equal(ls.getItem('nothing-here'), null);

    ls.removeItem('_subscriptions');
    test.deepEqual(ls.listItems(), ['_student_registration']);
    test.done();
};
