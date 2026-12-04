"use strict";

var Quiz = require('../lib/quizlib.js');
var answerchain = require('tutorweb-quizlib/src/answerchain.js');
var tk = require('timekeeper');
var Promise = require('es6-promise').Promise;

function MockLocalStorage() {
    this.obj = {};
    this.length = 0;

    this.removeItem = function (key) {
        this.length--;
        return delete this.obj[key];
    };

    this.getItem = function (key) {
        var value = this.obj[key];
        return typeof value === 'undefined' ? null : value;
    };

    this.setItem = function (key, value) {
        if (!this.obj.hasOwnProperty(key)) {
            this.length++;
        }
        return this.obj[key] = value;
    };

    this.key = function (i) {
        return Object.keys(this.obj)[i];
    };
}

function MockAjaxApi() {
    this.count = 0;
    this.responses = {};
    this.data = {};
    this.cached = {};

    // As ajaxApi does it: no identity until registration hands one over,
    // and nothing on the client mints one
    this.uuid = null;

    this.studentUuid = function () {
        return this.uuid;
    };

    // As ajaxApi does it: twConfig.syncUri where the deployment has one,
    // the lecture's own URI otherwise
    this.syncTo = null;
    // ...and twConfig.seedSubscriptions where an app build bundles a table
    this.seedFrom = null;

    // As ajaxApi does it: a build with content bundled into it
    this.isSeeded = function () {
        return !!this.seedFrom;
    };

    // Content an app build shipped with, by URI. Served as soon as it is
    // asked for rather than through block(), a bundled file being a local
    // read that nothing waits on
    this.bundle = {};

    // As ajaxApi does: where a content path resolves to. The same path
    // either way from here - which origin it lands on is ajaxapi's business,
    // and is tested there
    this.contentUrl = function (uri) {
        return uri;
    };

    this.syncLecture = function (lecture, extras) {
        if (!this.syncTo) {
            return this.postJson(lecture.uri, lecture, extras);
        }
        if (!lecture.questions || lecture.questions.length === 0) {
            // As ajaxApi does: a lecture we don't hold yet is a file in the
            // bundle, and has no answers in it to send anywhere - an empty
            // question list being a lecture we don't hold
            return this.getJson(lecture.uri, extras);
        }
        // As ajaxApi does: a sync endpoint gets which lecture and what was
        // answered, and nothing it gave us in the first place
        return this.postJson(this.syncTo, {
            uri: lecture.uri,
            answerQueue: lecture.answerQueue,
        }, extras);
    };

    this.registerStudent = function (data, extras) {
        var self = this;

        if (!this.syncTo) {
            // As ajaxApi does: only a new-style backend has anywhere to
            // register, so there is nobody to ask and nothing comes back
            return Promise.resolve(null);
        }
        return this.postJson('register', data, extras).then(function (reg) {
            // As ajaxApi does: whoever the server says we are, we are
            if (reg && reg.uuid) {
                self.uuid = reg.uuid;
            }
            return reg;
        });
    };

    this.studentAward = function (data, extras) {
        // As ajaxApi does: the backend's own endpoint, or the Plone browser
        // view it was ported from
        return this.postJson(
            this.syncTo ? 'award' : '/@@quizdb-student-award',
            data,
            extras
        );
    };

    this.syncSubscriptions = function (postData, extras) {
        if (this.seedFrom) {
            // As ajaxApi does: the table an app build bundles, which has no
            // opinion on what the student subscribed to
            return this.getJson(this.seedFrom, extras);
        }
        return this.postJson('/@@quizdb-subscriptions', postData, extras);
    };

    this.getHtml = function (uri) {
        return this.block('GET ' + uri + ' ' + this.count++, undefined);
    }

    this.getJson = function (uri) {
        if (this.bundle.hasOwnProperty(uri)) {
            // A copy, as a fresh parse of the file would be
            return Promise.resolve(JSON.parse(JSON.stringify(this.bundle[uri])));
        }
        return this.block('GET ' + uri + ' ' + this.count++, undefined);
    }

    this.postJson = function (uri, data) {
        return this.block('POST ' + uri + ' ' + this.count++, data);
    }

    this.getCachedJson = function (uri, timeout) {
        if (this.cached[uri] !== undefined) {
            return Promise.resolve(this.cached[uri]);
        }
        return this.block('GET ' + uri + ' ' + this.count++, undefined).then(function (resp) {
            this.cached[uri] = resp;
            return resp;
        }.bind(this));
    }

    this.injectCache = function (uri, ret) {
        this.cached[uri] = ret;
        return Promise.resolve();
    };

    this.listCached = function () {
        return new Set(Object.keys(this.cached));
    }

    this.removeUnusedCache = function (expected_uris) {
        Object.keys(this.cached).forEach(function (uri) {
            if (!expected_uris.has(uri)) {
                delete this.cached[uri];
            }
        }.bind(this));
    }

    this.ajax = function (call) {
        return this.block(call.type + ' ' + call.url + ' ' + this.count++);
    }

    /** Block until responses[promiseId] contains something to resolve to */
    this.block = function (promiseId, data) {
        var self = this, timerTick = 10;
        //console.trace(promiseId);
        self.responses[promiseId] = null;
        this.data[promiseId] = data;

        return new Promise(function(resolve, reject) {
            setTimeout(function tick() {
                var r = self.responses[promiseId];
                if (r === undefined) {
                    console.log('WAITING: "' + promiseId + '" / ', Object.keys(self.responses));
                    return setTimeout(tick(), timerTick);
                }

                delete self.responses[promiseId];
                delete self.data[promiseId];
                if (r instanceof Error) {
                    reject(r);
                } else {
                    resolve(r);
                }
            }, timerTick);
        });
    };

    this.getQueue = function () {
        return Object.keys(this.responses);
    };

    this.waitForQueue = function (expectedResponses) {
        var self = this,
            waited = 0;

        function allEqual(a, b) {
            var i;

            if (a.length !== b.length) {
                return false;
            }

            for (i = 0; i < a.length; i++) {
                if (a[i] !== b[i]) {
                    return false;
                }
            }
            return true;
        }

        return new Promise(function pollQueue(resolve, reject) {
            if (allEqual(Object.keys(self.responses), expectedResponses)) {
                resolve(self.responses);
            } else if(waited > 10) {
                reject(self.responses);
            } else {
                waited++;
                setTimeout(pollQueue.bind(null, resolve, reject), 5);
            }
        });
    };

    this.setResponse = function (promiseId, ret) {
        var parts = promiseId.split(" ");

        return this.responses[promiseId] = ret;
    };
}

// A uuid as registration hands one over - nothing on the client mints one
var UT_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

// quizlib asks twConfig what kind of backend it has - see isRegistered() -
// and the whole suite shares one process, so a test that cares says so, and
// tearDown puts it back
function setTwConfig(twConfig) {
    global.window = Object.assign({}, global.window, { twConfig: twConfig });
}

/**
  * window.twAds as the Cordova wrapper defines it - src/twads.js, which lives
  * there and not here, so a plain web build has no ad layer at all.
  *
  * (result) is what showInterstitial() resolves with: true for an ad shown
  * and dismissed, false for one that failed. Pass undefined for no twAds at
  * all, which is the state setUp leaves behind.
  *
  * Returns a counter of how many ads were asked for since this call, which is
  * the only way to tell "no ad was offered" from "one was offered and the
  * dice or the SDK said no" - they are different claims about the student's
  * experience, and only one of them interrupted them
  */
function setTwAds(result) {
    var ads = { offered: 0 };

    global.window = Object.assign({}, global.window, {
        twAds: result === undefined ? undefined : {
            showInterstitial: function () {
                ads.offered += 1;
                return Promise.resolve(result);
            }
        }
    });
    return ads;
}

// ad_prob is a lecture setting, and _withLecture re-reads the lecture every
// call - so this takes effect on the next getNewQuestion
function setAdProb(ls, prob) {
    var lec = JSON.parse(ls.getItem('ut:lecture0'));

    lec.settings.ad_prob = prob;
    ls.setItem('ut:lecture0', JSON.stringify(lec));
}

// syncSubscriptions / syncLecture report their progress; nothing to do with it here
function noProgress() {
    return;
}

function getQn(quiz, practiceMode) {
    return quiz.getNewQuestion({practice: practiceMode});
}
function setAns(quiz, choice) {
    return quiz.setQuestionAnswer(
        typeof(choice) === "object" ? choice
            : [{name: "answer", value: choice}]);
}
function setCurLec(quiz, tutUri, lecUri) {
    return quiz.setCurrentLecture({
        lecUri: lecUri,
    });
}
function newTutorial(quiz, tut_uri, extra_settings, question_counts) {
    var question_objects = {},
        settings = { "hist_sel": '0' };

    Object.keys(extra_settings || {}).map(function (k) {
        settings[k] = extra_settings[k];
    });

    return quiz.insertTutorial(tut_uri, 'UT tutorial', question_counts.map(function (question_count, lec_i) {
        return {
            "answerQueue": [],
            "questions": Array.apply(null, Array(question_count)).map(function (ignore, qn_i) {
                var qn_uri = tut_uri + ":lec" + lec_i + ":qn" + qn_i;

                question_objects[qn_uri] = {
                    "text": '<div>The symbol for the set of all irrational numbers is... (' + qn_uri + ')</div>',
                    "choices": [
                        '<div>$\\mathbb{R} \\backslash \\mathbb{Q}$ (me)</div>',
                        '<div>$\\mathbb{Q} \\backslash \\mathbb{R}$</div>',
                        '<div>$\\mathbb{N} \\cap \\mathbb{Q}$</div>' ],
                    "shuffle": [0, 1, 2],
                    "answer": {
                        "explanation": "<div>\nThe symbol for the set of all irrational numbers (a)\n</div>",
                        "correct": [0]
                    }
                };

                return { "uri": qn_uri, "chosen": qn_i * 20, "correct": 100 };
            }),
            "settings": settings,
            "uri": tut_uri + ":lec" + lec_i,
            "question_uri": tut_uri + ":lec" + lec_i + ":all-questions",
        };
    }), question_objects);
};

// Find the first answer in qn that is correct
function chooseAnswer(args, correct) {
    var i;
    for (i = 0; i < args.qn.choices.length; i++) {
        if (args.qn.choices[i].indexOf('(me)') > -1) {
            if (correct) {
                return args.a.ordering.indexOf(i);
            }
        } else {
            if (!correct) {
                return args.a.ordering.indexOf(i);
            }
        }
    }
    throw "No suitable answer";
}


module.exports.setUp = function (callback) {
    this.utTutorial = { "title": "UT tutorial", "lectures": []};

    this.utTutorial.lectures.push({
        "answerQueue": [],
        "questions": [
            {"uri": "ut:question0", "chosen": 20, "correct": 100},
            {"uri": "ut:question1", "chosen": 40, "correct": 100},
            {"uri": "ut:question2", "chosen": 60, "correct": 100},
        ],
        "settings": {
            "hist_sel": 0,
        },
        "uri":"ut:lecture0",
        "question_uri":"ut:lecture0:all-questions",
    });

    this.utQuestions = {
        "ut:question0" : {
            "text": '<div>The symbol for the set of all irrational numbers is... (a)</div>',
            "choices": [
                '<div>$\\mathbb{R} \\backslash \\mathbb{Q}$ (me)</div>',
                '<div>$\\mathbb{Q} \\backslash \\mathbb{R}$</div>',
                '<div>$\\mathbb{N} \\cap \\mathbb{Q}$</div>' ],
            "shuffle": [0, 1, 2],
            "answer": {
                "explanation": "<div>\nThe symbol for the set of all irrational numbers (a)\n</div>",
                "correct": [0]
            }
        },
        "ut:question1" : {
            "text": '<div>The symbol for the set of all irrational numbers is... (b)</div>',
            "choices": [
                '<div>$\\mathbb{R} \\backslash \\mathbb{Q}$ (me)</div>',
                '<div>$\\mathbb{Q} \\backslash \\mathbb{R}$</div>',
                '<div>$\\mathbb{N} \\cap \\mathbb{Q}$ (me)</div>' ],
            "shuffle": [0, 1],
            "answer": {
                "explanation": "<div>\nThe symbol for the set of all irrational numbers (b)\n</div>",
                "correct": [0, 2]
            }
        },
        "ut:question2" : {
            "text": '<div>The symbol for the set of all irrational numbers is... (c)</div>',
            "choices": [
                '<div>$\\mathbb{R} \\backslash \\mathbb{Q} (me)$</div>',
                '<div>$\\mathbb{Q} \\backslash \\mathbb{R}$</div>',
                '<div>$\\mathbb{N} \\cap \\mathbb{Q}$</div>' ],
            "shuffle": [0, 1, 2],
            "answer": {
                "explanation": "<div>\nThe symbol for the set of all irrational numbers (c)\n</div>",
                "correct": [0]
            }
        },
    };

    /** Configure a simple tutorial/lecture, ready for questions */
    this.defaultLecture = function (quiz, settings, questions) {
        var self = this;

        return quiz.insertTutorial('ut:tutorial0', 'UT tutorial', [
            {
                "answerQueue": [],
                "questions": [
                    {"uri": "ut:question0", "chosen": 20, "correct": 100},
                    {"uri": "ut:question1", "chosen": 40, "correct": 100},
                    {"uri": "ut:question2", "chosen": 40, "correct": 100},
                ],
                "settings": settings || { "hist_sel": '0' },
                "uri":"ut:lecture0",
                "question_uri":"ut:lecture0:all-questions",
            },
        ], questions || self.utQuestions).then(function () {
            return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});
        });
    };

    setTwConfig({});
    setTwAds(undefined);
    callback();
};

module.exports.tearDown = function (callback) {
    setTwConfig({});
    setTwAds(undefined);
    callback();
};

/**
  * registerStudent should get this student's settings, for the lectures the
  * dump bundles without any - see ANSWERCHAIN.rst 4.1 and the app-backend
  * README
  */
module.exports.test_registerStudent = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var settings = { hist_sel: '0.5', iaa_type: 'adaptive', grade_nmin: '8' };
    var regPromise, uuid, asked;

    // A deployment with a backend to register with - see ajaxApi.registerStudent()
    setTwConfig({ syncUri: '/sync' });
    aa.syncTo = '/sync';

    tk.travel(new Date(1792403610 * 1000));
    regPromise = quiz.registerStudent();
    return aa.waitForQueue(['POST register 0']).then(function () {
        // Nobody yet: an identity is the server's to give, and this is the
        // call that asks for one
        test.equal(aa.studentUuid(), null);

        // Not registered until the server has answered, which is what
        // page_start.js's accept step is waiting on
        test.equal(quiz.isRegistered(), false);

        // Our clock goes with it, and nothing else: every time in the answer
        // queue comes off the same one, so a reading of it next to the
        // server's is what makes those comparable later
        test.deepEqual(aa.data['POST register 0'], {
            client_time: 1792403610,
        });
        tk.reset();

        uuid = UT_UUID;
        aa.setResponse('POST register 0', {
            uuid: uuid,
            registered: 1792403600,
            client_registered: 1792403610,
            settings: settings,
        });
        return regPromise;

    }).then(function (reg) {
        test.deepEqual(reg.settings, settings);
        test.deepEqual(quiz._studentSettings(), settings);
        test.equal(quiz.isRegistered(), true);

        // ...and we are whoever it said we are, from here on
        test.equal(aa.studentUuid(), uuid);

        // Both clocks are kept, which is the pair a comparison needs
        test.equal(quiz._studentRegistration().registered, 1792403600);
        test.equal(quiz._studentRegistration().client_registered, 1792403610);

        // Registered already, so we don't ask again at all: everything
        // registration returns is written once, so a second call could only
        // tell us what we hold - and starting up would wait on a network
        asked = aa.count;
        return quiz.registerStudent();
    }).then(function (reg) {
        test.deepEqual(quiz._studentSettings(), settings, 'left as it was');
        test.equal(aa.count, asked, 'nothing asked');
        test.deepEqual(aa.getQueue(), [], 'nothing left pending either');
        test.deepEqual(reg.settings, settings, 'the registration we already had');

        // NB: No chain root in any of this - a root names a lecture as well
        // as a student, so it comes with its lecture instead. See
        // test_sealAnswersLectureRoot
        test.equal(reg.root_sha, undefined);

        // What a bundled lecture then does with the settings is
        // test_syncSubscriptionsUsesRegisteredSettings
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * Registering where there is nobody to register with is not an error: a
  * Plone deployment knows who we are from the login, and hands a lecture's
  * settings over with the lecture - see ajaxApi.registerStudent()
  */
module.exports.test_registerStudentWithoutABackend = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    return quiz.registerStudent().then(function (reg) {
        test.equal(reg, null);
        test.deepEqual(aa.getQueue(), [], 'nothing asked');
        test.deepEqual(Object.keys(ls.obj), [], 'nothing kept');

        // Registered as far as anything here is concerned: there is nothing
        // to wait for, so page_start.js asks nothing and goes straight to
        // the sync
        test.equal(quiz.isRegistered(), true);

        // ...and nobody is answering as far as the chains are concerned:
        // no identity, so nothing to root one on, and an answer goes
        // unsealed - see test_sealAnswersWithoutAnIdentity
        test.equal(aa.studentUuid(), null);
        test.deepEqual(quiz._studentSettings(), {}, 'and the client\'s own defaults');
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * The *first* registration isn't optional: without it there are no settings
  * to drill under, and no record on the server of when this student started
  */
module.exports.test_registerStudentMustSucceedFirstTime = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var regPromise;

    aa.syncTo = '/sync';
    regPromise = quiz.registerStudent();
    return aa.waitForQueue(['POST register 0']).then(function () {
        aa.setResponse('POST register 0', new Error('tutorweb::neterror::Currently offline'));
        return regPromise;
    }).then(function () {
        test.ok(false, 'Should not have resolved');
        test.done();
    })['catch'](function (err) {
        test.equal(err.message, 'tutorweb::neterror::Currently offline');

        // Nobody still: the identity would have come back with the
        // registration, so the student gets one when they find a connection
        test.equal(aa.studentUuid(), null);
        test.deepEqual(quiz._studentSettings(), {}, 'nothing to drill under yet');
        test.done();
    });
};

/** A bundled lecture is given the settings registration drew for us */
module.exports.test_syncSubscriptionsUsesRegisteredSettings = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var settings = { hist_sel: '0.5', grade_nmin: '8' };
    var seedTable = { children: [
        { id: 'tutorials/dept/tut0.json', title: 'UT seed tutorial', children: [
            { uri: 'ut:seedlec0', title: 'Seeded lecture 0' },
        ] },
    ] };
    var syncPromise;

    // An app build: bundled table and lectures, answers to a sync endpoint
    aa.seedFrom = 'ut:seed-subscriptions';
    aa.syncTo = '/sync';
    // As @@quizdb-tutorial-dump writes a lecture that states no hist_sel of
    // its own: no settings, no answerQueue
    aa.bundle['ut:seedlec0'] = {
        uri: 'ut:seedlec0',
        title: 'Seeded lecture 0',
        questions: [{uri: 'ut:question0', _type: 'regular', online_only: false}],
    };
    quiz.ls.setItem('_student_registration', { settings: settings });

    syncPromise = quiz.syncSubscriptions({}, noProgress);
    return aa.waitForQueue(['GET ut:seed-subscriptions 0']).then(function () {
        // Registered already, so nothing was asked before the table
        aa.setResponse('GET ut:seed-subscriptions 0', seedTable);
        return syncPromise;
    }).then(function () {
        test.deepEqual(quiz.ls.getItem('ut:seedlec0').settings, settings);

        // ...and a lecture that brought its own has them win, the rest
        // of the global ones still drilled under
        syncPromise = quiz.syncSubscriptions({ syncForce: true }, noProgress);
        return aa.waitForQueue(['GET ut:seed-subscriptions 1']);
    }).then(function () {
        aa.setResponse('GET ut:seed-subscriptions 1', seedTable);
        return aa.waitForQueue(['POST /sync 2']);
    }).then(function () {
        aa.setResponse('POST /sync 2', { settings: { hist_sel: '1' }, answerQueue: [] });
        return syncPromise;
    }).then(function () {
        test.deepEqual(quiz.ls.getItem('ut:seedlec0').settings, { hist_sel: '1', grade_nmin: '8' });
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * syncLecture should post where ajaxApi takes lectures, with the lecture
  * saying which lecture it is - see ajaxApi.syncLecture()
  */
module.exports.test_syncLectureUsesTheSyncEndpoint = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var syncPromise;

    aa.syncTo = '/sync';
    return this.defaultLecture(quiz).then(function (args) {
        syncPromise = quiz.syncLecture('ut:lecture0', { syncForce: true, skipQuestions: true });

        // Not to the lecture's own URI, which the static content now uses
        return aa.waitForQueue(['POST /sync 0']);
    }).then(function () {
        // Which lecture, and what was answered in it - the questions and the
        // settings the server gave us don't go back to it
        test.deepEqual(Object.keys(aa.data['POST /sync 0']).sort(), ['answerQueue', 'uri']);
        test.equal(aa.data['POST /sync 0'].uri, 'ut:lecture0');
        aa.setResponse('POST /sync 0', { settings: {}, answerQueue: [] });
        return syncPromise;
    }).then(function () {
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * syncLecture should read a bundled lecture back out of the bundle while it
  * holds no questions, so an install that stored one before the dump listed
  * its questions repairs itself
  */
module.exports.test_syncLectureRereadsABundledLectureWithNoQuestions = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var seedLecture = {
        uri: 'ut:seedlec0',
        title: 'Overview',
        questions: [
            {uri: 'ut:question0', _type: 'historical', chosen: 20, correct: 10, online_only: false},
        ],
        settings: { hist_sel: '1' },
    };
    var syncPromise;

    // An app build: the answers go to a sync endpoint, the content is bundled
    setTwConfig({ syncUri: '/sync', seedSubscriptions: 'ut:seed-subscriptions' });
    aa.seedFrom = 'ut:seed-subscriptions';
    aa.syncTo = '/sync';
    aa.bundle['ut:seedlec0'] = seedLecture;

    // What an install that opened this lecture before the dump carried its
    // historical questions has in local storage: a lecture with nothing to
    // ask, which iaa.js refuses with "Lecture has no questions"
    // NB: quiz.ls, the JSON wrapper, as the app itself writes it
    quiz.ls.setItem('ut:seedlec0', {
        uri: 'ut:seedlec0',
        title: 'Overview',
        questions: [],
        settings: { hist_sel: '1' },
        answerQueue: [],
    });

    syncPromise = quiz.syncLecture('ut:seedlec0', {
        skipQuestions: true,
        skipCleanup: true,
    });

    // Nothing is sent to the sync endpoint: there are no answers in a
    // lecture that could never ask a question
    return syncPromise.then(function () {
        test.deepEqual(aa.getQueue(), []);

        // The questions are the bundle's, and what was stored is not
        return quiz.ls.getLecture('ut:seedlec0');
    }).then(function (lec) {
        test.deepEqual(lec.questions, seedLecture.questions);
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * Re-reading a lecture out of the bundle should keep whatever was answered
  * in it, so a repair doesn't cost the student their work
  */
module.exports.test_syncLectureKeepsTheAnswerQueueWhenItRereadsALecture = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var answer = {
        uri: 'ut:question0',
        answer_time: 1792403615,
        student_answer: 1,
        correct: true,
    };
    var syncPromise;

    setTwConfig({ syncUri: '/sync', seedSubscriptions: 'ut:seed-subscriptions' });
    aa.seedFrom = 'ut:seed-subscriptions';
    aa.syncTo = '/sync';
    // As the dump writes a lecture: no answerQueue of its own, there being
    // no student in it
    aa.bundle['ut:seedlec0'] = {
        uri: 'ut:seedlec0',
        title: 'Overview',
        questions: [
            {uri: 'ut:question0', _type: 'historical', chosen: 20, correct: 10, online_only: false},
        ],
        settings: { hist_sel: '1' },
    };

    // A lecture with nothing to ask any more, but an answer still waiting to
    // go up: whatever emptied its question list, the answer is the student's
    quiz.ls.setItem('ut:seedlec0', {
        uri: 'ut:seedlec0',
        title: 'Overview',
        questions: [],
        settings: { hist_sel: '1' },
        answerQueue: [answer],
    });

    // The answer is unsynced, so this one has something to send
    syncPromise = quiz.syncLecture('ut:seedlec0', {
        skipQuestions: true,
        skipCleanup: true,
    });

    return aa.waitForQueue(['POST /sync 0']).then(function () {
        test.deepEqual(aa.data['POST /sync 0'].answerQueue, [answer]);
        aa.setResponse('POST /sync 0', {
            settings: { hist_sel: '0' },
            answerQueue: [Object.assign({}, answer, { synced: true })],
        });
        return syncPromise;
    }).then(function () {
        // The server has the answer now...
        test.equal(quiz.ls.getItem('ut:seedlec0').answerQueue[0].synced, true);

        // ...and the questions to ask are the bundle's, as is the hist_sel
        // to ask them under - the one the sync reply carried describes the
        // student, and the lecture's own describes the lecture
        return quiz.ls.getLecture('ut:seedlec0');
    }).then(function (lec) {
        test.equal(lec.questions.length, 1);
        test.equal(lec.settings.hist_sel, '1');
        // NB: The entry the server gave back, running totals and all
        test.equal(lec.answerQueue.length, 1);
        test.equal(lec.answerQueue[0].uri, answer.uri);
        test.equal(lec.answerQueue[0].synced, true);
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * syncSubscriptions should fill the subscription table from bundled
  * content, then sync what was answered in it
  */
module.exports.test_syncSubscriptionsFromBundledContent = function (test) {
    var self = this;
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var regPromise, syncPromise, drillPromise, answer;

    // A subscriptions.json as bin/fetch-tutorial.py writes it: tutorials have
    // an 'id' and no 'uri' of their own, their lectures named by URI
    var seedTable = { "children": [
        {
            "id": 'tutorials/dept/tut0.json',
            "title": 'UT seed tutorial',
            "children": [
                { "uri": 'ut:seedlec0', "title": 'Seeded lecture 0' },
                { "uri": 'ut:seedlec1', "title": 'Seeded lecture 1' },
            ],
        },
    ] };

    // A lecture as @@quizdb-tutorial-dump writes it: no settings, answerQueue
    // or user, there being no student in a dump, and no question_uri either
    function seedLecture(i) {
        return {
            "uri": 'ut:seedlec' + i,
            "title": 'Seeded lecture ' + i,
            // NB: Only one, so there's no doubt which one a drill asks for
            "questions": [
                {"uri": "ut:question0", "_type": "regular", "chosen": 20, "correct": 10, "online_only": false},
            ],
        };
    }

    // An app build: bundled table and lectures, answers to a sync endpoint
    aa.seedFrom = 'ut:seed-subscriptions';
    aa.syncTo = '/sync';
    aa.bundle['ut:seedlec0'] = seedLecture(0);
    aa.bundle['ut:seedlec1'] = seedLecture(1);

    // As page_start.js launches: register, then sync
    regPromise = quiz.registerStudent();
    return aa.waitForQueue(['POST register 0']).then(function () {
        // A first run, so this is where the student comes into existence
        aa.setResponse('POST register 0', { uuid: UT_UUID, registered: 1792403600 });
        return regPromise;
    }).then(function () {
        syncPromise = quiz.syncSubscriptions({}, noProgress);
        return aa.waitForQueue(['GET ut:seed-subscriptions 1']);
    }).then(function () {
        aa.setResponse('GET ut:seed-subscriptions 1', seedTable);

        // The table is the only thing asked for: the lectures it names come
        // out of the bundle, and their questions aren't fetched until asked
        return syncPromise;

    }).then(function () {
        test.deepEqual(Object.keys(ls.obj).sort(), [
            '_student_registration',
            '_subscriptions',
            'ut:seedlec0',
            'ut:seedlec1',
        ]);

        // Registering is where the identity the answer chains hang off came
        // from - see ANSWERCHAIN.rst 4.1
        test.equal(aa.studentUuid(), UT_UUID);

        // The bundled table is the subscription table now
        test.deepEqual(quiz.ls.getItem('_subscriptions'), seedTable);

        // ...and what the dump left to us is filled in
        test.deepEqual(quiz.ls.getItem('ut:seedlec0').answerQueue, []);
        // Nothing registered drew us any settings, so the drill falls back
        // to the client's own defaults
        test.deepEqual(quiz.ls.getItem('ut:seedlec0').settings, {});
        test.equal(quiz.ls.getItem('ut:seedlec0').question_uri, undefined);

        // The student's state is all that is stored: the content is in the
        // app already, and a copy here is one more thing able to go stale
        test.deepEqual(Object.keys(quiz.ls.getItem('ut:seedlec0')).sort(), [
            'answerQueue',
            'settings',
        ]);

        // Nothing has been pre-fetched into the question cache
        test.deepEqual(Array.from(aa.listCached()).sort(), []);

        return quiz.setCurrentLecture({lecUri: 'ut:seedlec0'});

    // Drilling it fetches each question as it's asked for, there being no
    // all-questions bundle to pull in
    }).then(function () {
        drillPromise = getQn(quiz, false);
        return aa.waitForQueue(['GET ut:question0 2']);
    }).then(function () {
        aa.setResponse('GET ut:question0 2', self.utQuestions['ut:question0']);
        return drillPromise;
    }).then(function (args) {
        test.equal(args.a.uri, 'ut:question0');
        return setAns(quiz, chooseAnswer(args, true));

    // Syncing again doesn't fetch the lectures back, it sends what was
    // answered in them
    }).then(function () {
        syncPromise = quiz.syncSubscriptions({}, noProgress);
        return aa.waitForQueue(['GET ut:seed-subscriptions 3']);
    }).then(function () {
        // The table is all it asks for: registering is page_start.js's job,
        // once per launch, not this call's
        aa.setResponse('GET ut:seed-subscriptions 3', seedTable);

        // ...and only the lecture with an answer in it has anything to say
        return aa.waitForQueue(['POST /sync 4']);
    }).then(function () {
        answer = aa.data['POST /sync 4'].answerQueue[0];
        test.equal(aa.data['POST /sync 4'].uri, 'ut:seedlec0');
        test.equal(answer.uri, 'ut:question0');

        aa.setResponse('POST /sync 4', {
            uri: 'ut:seedlec0',
            answerQueue: [Object.assign({}, answer, { synced: true })],
        });
        return syncPromise;
    }).then(function () {
        test.deepEqual(quiz.ls.getItem('_subscriptions'), seedTable);

        // The answer is ours still, and the server says it has it now
        test.equal(quiz.ls.getItem('ut:seedlec0').answerQueue.length, 1);
        test.equal(quiz.ls.getItem('ut:seedlec0').answerQueue[0].synced, true);

        // The content is still the bundle's to give, a sync endpoint
        // sending none back and local storage keeping none
        test.equal(quiz.ls.getItem('ut:seedlec0').questions, undefined);

        // Nothing bundled is garbage: the table it was listed in owns it
        return quiz.removeUnusedObjects();
    }).then(function () {
        test.deepEqual(Object.keys(ls.obj).sort(), [
            '_student_registration',
            '_subscriptions',
            'ut:seedlec0',
            'ut:seedlec1',
        ]);

    }).then(function () {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * A bundled lecture's content comes out of the bundle every time, so an app
  * update's content wins over whatever local storage was left holding
  */
module.exports.test_bundledContentWinsOverLocalStorage = function (test) {
    var self = this;
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var drillPromise;

    setTwConfig({ syncUri: '/sync', seedSubscriptions: 'ut:seed-subscriptions' });
    aa.seedFrom = 'ut:seed-subscriptions';
    aa.syncTo = '/sync';

    // The lecture as this build ships it: a revision lecture, whose whole
    // bank is the earlier lectures' questions
    aa.bundle['ut:seedlec0'] = {
        uri: 'ut:seedlec0',
        title: 'Overview',
        questions: [
            {uri: 'ut:question0', _type: 'historical', chosen: 20, correct: 10, online_only: false},
        ],
        settings: { hist_sel: '1' },
    };

    // What an install from before that build has: the title and questions it
    // shipped with then, and the hist_sel its last sync left behind - the
    // sync endpoint sends the student's settings, and 0 is this deployment's
    // default for a lecture that doesn't state one
    quiz.ls.setItem('ut:seedlec0', {
        title: 'Overview (old)',
        questions: [
            {uri: 'ut:questionGone', _type: 'regular', chosen: 1, correct: 0, online_only: false},
        ],
        settings: { hist_sel: '0', grade_nmin: '8' },
        answerQueue: [],
    });

    return quiz.setCurrentLecture({ lecUri: 'ut:seedlec0' }).then(function (args) {
        // The title is the bundle's
        test.equal(args.lecTitle, 'Overview');

        drillPromise = getQn(quiz, false);
        return aa.waitForQueue(['GET ut:question0 0']);
    }).then(function () {
        aa.setResponse('GET ut:question0 0', self.utQuestions['ut:question0']);
        return drillPromise;
    }).then(function (args) {
        // ...so are the questions. And it took the bundle's hist_sel to ask
        // one at all: with the stored 0, iaa.js refuses a lecture whose
        // questions are all historical
        test.equal(args.a.uri, 'ut:question0');

        return quiz.ls.getLecture('ut:seedlec0');
    }).then(function (lec) {
        test.equal(lec.settings.hist_sel, '1');
        // The student's own settings are still drilled under the lecture's
        test.equal(lec.settings.grade_nmin, '8');

        // ...and the content that was stored is gone, rather than sitting
        // there to be overridden again
        test.deepEqual(Object.keys(quiz.ls.getItem('ut:seedlec0')).sort(), [
            'answerQueue',
            'settings',
        ]);
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * The start page summarises the student's work, so it reads local storage
  * and not the bundle: the table names every lecture, and each one of those
  * is a file of question listings in a seeded build
  */
module.exports.test_getAvailableLecturesReadsNoBundledContent = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var seedTable = { children: [
        { id: 'tutorials/dept/tut0.json', title: 'UT seed tutorial', children: [
            { uri: 'ut:seedlec0', title: 'Seeded lecture 0' },
        ] },
    ] };

    setTwConfig({ syncUri: '/sync', seedSubscriptions: 'ut:seed-subscriptions' });
    aa.seedFrom = 'ut:seed-subscriptions';
    aa.syncTo = '/sync';
    // NB: Nothing in aa.bundle, so reading a lecture out of it would block.
    // Summarising one must not need to.
    quiz.ls.setItem('_subscriptions', seedTable);
    quiz.ls.setItem('ut:seedlec0', {
        settings: {},
        answerQueue: [{
            uri: 'ut:question0',
            answer_time: 1792403615,
            correct: true,
            synced: true,
            lec_answered: 1,
            lec_correct: 1,
            grade_after: 3.5,
        }],
    });

    return quiz.getAvailableLectures().then(function (subs) {
        test.deepEqual(subs.lectures, {
            'ut:seedlec0': {
                grade: 'Answered 1 questions, 1 correctly.\nYour grade: 3.5',
                synced: true,
                // Not claimed: the questions are the app's files, but a
                // seeded web deployment still fetches them
                offline: false,
            },
        });
        // Nothing was asked for, of the bundle or anything else
        test.deepEqual(aa.getQueue(), []);
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * Without a bundle there is nowhere else to read the content from, so local
  * storage goes on keeping it
  */
module.exports.test_localStorageKeepsTheContentWithoutABundle = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    // No seedSubscriptions, so these lectures came from the portal
    return this.defaultLecture(quiz).then(function () {
        return getQn(quiz, false);
    }).then(function (args) {
        return setAns(quiz, chooseAnswer(args, true));
    }).then(function () {
        var stored = quiz.ls.getItem('ut:lecture0');

        test.equal(stored.questions.length, 3);
        test.equal(stored.question_uri, 'ut:lecture0:all-questions');
        test.equal(stored.answerQueue.length, 1);
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_getAvailableLectures = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    return this.defaultLecture(quiz).then(function (args) {
        // At the start, everything should be synced
        return quiz.getAvailableLectures();
    }).then(function (subs) {
        test.deepEqual(subs.subscriptions, { children: [
            { id: 'ut:tutorial0', title: 'UT tutorial', children: [
                { uri: 'ut:lecture0', title: 'Lecture ut:lecture0' },
            ]},
        ]})
        test.deepEqual(subs.lectures, {
            'ut:lecture0': { grade: '', synced: true, offline: true },
        });
    }).then(function (args) {
        // Answer a question
        return(getQn(quiz, false));
    }).then(function (args) {
        return(setAns(quiz, 0));
    }).then(function (args) {
        // Now one is unsynced
        return quiz.getAvailableLectures();
    }).then(function (subs) {
        var gradeStr;

        if (JSON.parse(ls.getItem('ut:lecture0')).answerQueue[0].correct) {
            gradeStr = 'Answered 1 questions, 1 correctly.\nYour grade: 3.5';
        } else {
            gradeStr = 'Answered 1 questions, 0 correctly.\nYour grade: 0';
        }

        test.deepEqual(subs.subscriptions, { children: [
            { id: 'ut:tutorial0', title: 'UT tutorial', children: [
                { uri: 'ut:lecture0', title: 'Lecture ut:lecture0' },
            ]},
        ]})
        test.deepEqual(subs.lectures, {
            'ut:lecture0': { grade: gradeStr, synced: false, offline: true },
        });

    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
}

/** Should only remove genuinely unused objects */
module.exports.test_removeUnusedObjects = function (test) {
    var self = this;
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var ajaxPromise;

    // Load associated questions and a random extra
    ls.setItem('camel', 'yes');

    return quiz.insertTutorial(
        'ut:tutorial0',
        self.utTutorial.title,
        self.utTutorial.lectures,
        self.utQuestions
    ).then(function () {

        test.deepEqual(Object.keys(ls.obj).sort(), [
            '_subscriptions',
            'camel',
            'ut:lecture0',
        ]);
        test.deepEqual(Array.from(aa.listCached()).sort(), [
            'ut:lecture0:all-questions',
        ]);

        ajaxPromise = quiz.syncLecture('ut:lecture0', true);
        return aa.waitForQueue(["POST ut:lecture0 0"]);

    }).then(function () {
        // Update lecture with new list of questions
        self.utTutorial.lectures[0].questions = [
            {"uri": "ut:question0", "chosen": 20, "correct": 100},
            {"uri": "ut:question3", "chosen": 20, "correct": 100},
        ];
        self.utTutorial.lectures[0].question_uri = 'ut:lecture0:more-all-questions'
        aa.setResponse('POST ut:lecture0 0', self.utTutorial.lectures[0]);
        return aa.waitForQueue(["GET ut:lecture0:more-all-questions 1"]);

    }).then(function () {
        // Give syncLecture the new all-questions object
        aa.setResponse('GET ut:lecture0:more-all-questions 1', self.utQuestions);
        return ajaxPromise;
    }).then(function () {
        // syncLecture tidies up the test data
        // NB: We don't store questions in localStorage any more
        test.deepEqual(Object.keys(ls.obj).sort(), [
            '_subscriptions',
            'ut:lecture0',
        ]);
        test.deepEqual(Array.from(aa.listCached()).sort(), [
            'ut:lecture0:more-all-questions',
        ]);

        // RemoveUnused does too
        ls.setItem('orange', 'yes');
        return quiz.removeUnusedObjects();
    }).then(function () {
        test.deepEqual(Object.keys(ls.obj).sort(), [
            '_subscriptions',
            'ut:lecture0',
        ]);
        test.deepEqual(Array.from(aa.listCached()).sort(), [
            'ut:lecture0:more-all-questions',
        ]);
    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/** syncLecture should maintain any unsynced answerQueue entries */
module.exports.test_syncLecture = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var call, assignedQns = [], ajaxPromise = null;
    var opStatus = {};

    function logProgress(s, t, msg) {
        opStatus = { succeeded: s, total: t, message: msg };
    }

    return quiz.insertTutorial('ut:tutorial0', 'UT tutorial', [
        {
            "answerQueue": [],
            "questions": [
                {"uri": "ut:question0", "chosen": 20, "correct": 100},
                {"uri": "ut:question1", "chosen": 40, "correct": 100},
                {"uri": "ut:question2", "chosen": 40, "correct": 100},
            ],
            "settings": { "hist_sel": 0 },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions",
        },
    // No answers yet.
    ], this.utQuestions).then(function () {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});

    // Should be nothing to do at start
    }).then(function (args) {
        ajaxPromise = quiz.syncLecture(null, false);
        return ajaxPromise;

    }).then(function (args) {
        test.deepEqual(aa.getQueue(), []);
        test.deepEqual(args, undefined);

    // Can force something to happen though
    }).then(function (args) {
        ajaxPromise = quiz.syncLecture(null, true, logProgress);
        return aa.waitForQueue(["POST ut:lecture0 0"]);

    }).then(function () {
        test.deepEqual(opStatus, { succeeded: 0, total: 3, message: 'Fetching lecture...' });
        test.deepEqual(aa.data['POST ut:lecture0 0'].answerQueue, []);
        aa.setResponse('POST ut:lecture0 0', aa.data['POST ut:lecture0 0']);
        return ajaxPromise;

    // Answer some questions
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        test.ok(args.answerData.explanation.indexOf('The symbol for the set') !== -1) // Make sure answerData gets through
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {

    // Now should want to sync
    }).then(function (args) {
        ajaxPromise = quiz.syncLecture(null, false, logProgress);
        return aa.waitForQueue(["POST ut:lecture0 1"]);

    }).then(function () {
        test.deepEqual(aa.data['POST ut:lecture0 1'].answerQueue.map(function (a) { return a.synced; }), [
            false, false, false
        ]);
        test.deepEqual(opStatus, { succeeded: 0, total: 3, message: 'Fetching lecture...' });
        return null; //NB: Leave it waiting

    // Answer another question before we do.
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));

    // Finish the AJAX call
    }).then(function (args) {
        aa.setResponse('POST ut:lecture0 1', {
            "answerQueue": [ {"camel" : 3, "answer_time": 5, "lec_answered": 8, "lec_correct": 3, "synced" : true} ],
            "questions": [
                {"uri": "ut:question0", "chosen": 20, "correct": 100},
                {"uri": "ut:question2", "chosen": 40, "correct": 100},
                {"uri": "ut:question8", "chosen": 40, "correct": 100},
            ],
            "removed_questions": ['ut:question1'],
            "settings": { "any_setting": 0.5 },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions-more",
        });
        return aa.waitForQueue(["GET ut:lecture0:all-questions-more 2"]);

    // Re-fetched replacement questions
    }).then(function () {
        test.deepEqual(opStatus, { succeeded: 1, total: 3, message: 'Fetching questions...' });
        aa.setResponse('GET ut:lecture0:all-questions-more 2', { "ut:question0": this.utQuestions["ut:question0"], "ut:question2": this.utQuestions["ut:question2"], "ut:question8": {
                "text": '<div>The symbol for the set of all irrational numbers is... (a)</div>',
                "choices": [
                    '<div>$\\mathbb{R} \\backslash \\mathbb{Q}$ (me)</div>',
                    '<div>$\\mathbb{Q} \\backslash \\mathbb{R}$</div>',
                    '<div>$\\mathbb{N} \\cap \\mathbb{Q}$</div>' ],
                "shuffle": [0, 1, 2],
                "answer": {
                    "explanation": "<div>\nThe symbol for the set of all irrational numbers (a)\n</div>",
                    "correct": [0]
                }
        }});
        return ajaxPromise;
    }.bind(this)).then(function (args) {
        return quiz._getQuestionData(JSON.parse(ls.getItem('ut:lecture0')), 'ut:question8').then(function (qn) {
            test.equal(qn.text, '<div>The symbol for the set of all irrational numbers is... (a)</div>');
        });

    // Lecture should have been updated, with additional question kept
    }).then(function (args) {
        var lec = JSON.parse(ls.getItem('ut:lecture0'));
        test.equal(lec.answerQueue.length, 2);
        test.deepEqual(lec.answerQueue[0], {
            "answer_time": 5,
            "camel" : 3,
            "lec_answered": 8,
            "lec_correct": 3,
            "practice_answered": 0,
            "practice_correct": 0,
            "synced" : true,
        });
        test.equal(lec.answerQueue[1].uri, assignedQns[3].uri);
        // Counts have been bumped up accordingly
        test.equal(lec.answerQueue[1].lec_answered, 9);
        test.equal(lec.answerQueue[1].lec_correct, lec.answerQueue[1].correct ? 4 : 3);
        // Practice counts initialised
        test.equal(lec.answerQueue[1].practice_answered, 0);
        test.equal(lec.answerQueue[1].practice_correct, 0);
        test.deepEqual(lec.answerQueue[1].synced, false);
        test.deepEqual(lec.settings, { "any_setting": 0.5 });

    // Take some questions, leave one unaswered, sync
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);

        ajaxPromise = quiz.syncLecture(null, false);
        return aa.waitForQueue(["POST ut:lecture0 3"]);

    }).then(function () {
        aa.setResponse('POST ut:lecture0 3', {
            "answerQueue": [ {"camel" : 3, "synced" : true} ],
            "questions": [
                {"uri": "ut:question0", "chosen": 20, "correct": 100},
                {"uri": "ut:question2", "chosen": 40, "correct": 100},
                {"uri": "ut:question8", "chosen": 40, "correct": 100},
            ],
            "removed_questions": ['ut:question1'],
            "settings": { "hist_sel": 0 },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions-more",
        });
        return ajaxPromise;

    // Unanswered question still on end
    }).then(function (args) {
        var lec = JSON.parse(ls.getItem('ut:lecture0'));
        test.equal(lec.answerQueue.length, 2);
        test.deepEqual(lec.answerQueue[0], {"camel" : 3, "synced" : true, lec_answered: 0, lec_correct: 0, practice_answered: 0, practice_correct: 0});
        test.equal(assignedQns.length, 6);
        test.equal(lec.answerQueue[1].uri, assignedQns[assignedQns.length - 1].uri);

    // Answer question, ask a practice question. Answer practice question mid-sync
    }).then(function (args) {
        return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, true));
    }).then(function (args) {
        assignedQns.push(args.a);
        ajaxPromise = quiz.syncLecture(null, false);
        return aa.waitForQueue(['POST ut:lecture0 4']);

    }.bind(this)).then(function () {
        return setAns(quiz, 0);
    }).then(function (args) {
        aa.setResponse('POST ut:lecture0 4', {
            "answerQueue": [ {"camel" : 3, "lec_answered": 8, "lec_correct": 3, "synced" : true} ],
            "questions": [
                {"uri": "ut:question0", "chosen": 20, "correct": 100},
                {"uri": "ut:question2", "chosen": 40, "correct": 100},
                {"uri": "ut:question8", "chosen": 40, "correct": 100},
            ],
            "removed_questions": ['ut:question1'],
            "settings": { "hist_sel": 0 },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions-more",
        });
        return ajaxPromise;
    }).then(function (args) {
        var lec = JSON.parse(ls.getItem('ut:lecture0'));
        test.equal(lec.answerQueue.length, 2);
        test.equal(assignedQns.length, 7);
        test.equal(lec.answerQueue[1].lec_answered, 9);
        // NB: assignedQns entries are what getNewQuestion handed back, taken
        // before the answer was given - whether it turned out to be correct is
        // only on the stored entry
        test.equal(lec.answerQueue[1].lec_correct, lec.answerQueue[1].correct ? 4 : 3);
        test.equal(lec.answerQueue[1].practice_answered, 1);
        test.equal(lec.answerQueue[1].practice_correct, lec.answerQueue[1].correct ? 1 : 0);

    // Counts start from zero if server doesn't tell us otherwise
    }).then(function (args) {
        var syncPromise = quiz.syncLecture(null, false);

        return aa.waitForQueue(['POST ut:lecture0 5']).then(function (args) {
            aa.setResponse('POST ut:lecture0 5', {
                "answerQueue": [
                    {"correct": true,  "practice": false, "synced" : true, "answer_time": 1 },
                    {"correct": true,  "practice": false, "synced" : true, "answer_time": 2 },
                    {"correct": false, "practice": true,  "synced" : true, "answer_time": 3 },
                    {"correct": true,  "practice": true,  "synced" : true, "answer_time": 4 },
                    {"correct": true,  "practice": false, "synced" : true, "answer_time": 5 },
                ],
                "questions": [
                    {"uri": "ut:question0", "chosen": 20, "correct": 100},
                    {"uri": "ut:question2", "chosen": 40, "correct": 100},
                    {"uri": "ut:question8", "chosen": 40, "correct": 100},
                ],
                "settings": { "hist_sel": 0 },
                "uri":"ut:lecture0",
                "question_uri":"ut:lecture0:all-questions-more",
            });
            return syncPromise;
        });
    }).then(function (args) {
        var lec = JSON.parse(ls.getItem('ut:lecture0'));
        function aqProperty(k) {
            return lec.answerQueue.map(function (a) { return a[k]; });
        }

        test.deepEqual(aqProperty('lec_answered'), [1,2,3,4,5]);
        test.deepEqual(aqProperty('lec_correct'),  [1,2,2,3,4]);
        test.deepEqual(aqProperty('practice_answered'), [0,0,1,2,2]);
        test.deepEqual(aqProperty('practice_correct'),  [0,0,0,1,1]);

    // Do a sync with the wrong user, we complain.
    }).then(function (args) {
        var lec = JSON.parse(ls.getItem('ut:lecture0'));

        lec.user = 'ut_student';
        ls.setItem('ut:lecture0', JSON.stringify(lec));
        ajaxPromise = quiz.syncLecture(null, true);
        return aa.waitForQueue(['POST ut:lecture0 6']);

    }).then(function (args) {
        aa.setResponse('POST ut:lecture0 6', {
            "answerQueue": [],
            "user": "not_the_user_you_are_looking_for",
            "questions": [],
            "settings": { "hist_sel": 0 },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions-otheruser",
        });
        return ajaxPromise.then(function () { test.fail() }).catch(function (err) {
            var lec = JSON.parse(ls.getItem('ut:lecture0'));

            test.ok(err.message.indexOf("not_the_user_you_are_looking_for") > -1);
            test.equal(lec.answerQueue.length, 5);
            test.equal(lec.questions.length, 3);
            test.ok(lec.user !== "not_the_user_you_are_looking_for");
        });

    // If lots of questions are added, just fetch the whole lot
    }).then(function (args) {
        ajaxPromise = quiz.syncLecture(null, true);
        return aa.waitForQueue(['POST ut:lecture0 7']);
    }).then(function (args) {
        aa.setResponse('POST ut:lecture0 7', {
            "answerQueue": [],
            "user": 'ut_student',
            "questions": [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15].map(function (i) {
                return {"uri": "ut:question" + i, "chosen": 20, "correct": 100} 
            }),
            "settings": { "hist_sel": 0 },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions-evenmore",
        });
        return aa.waitForQueue(['GET ut:lecture0:all-questions-evenmore 8']);
    }).then(function (args) {
        var newQuestions = {};

        [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15].map(function (i) {
            newQuestions['ut:question' + i] = {
                text: "This is Question " + i,
           }
        });
        aa.setResponse('GET ut:lecture0:all-questions-evenmore 8', newQuestions);
        return ajaxPromise.then(function () {
            // All new questions available
            Promise.all(Object.keys(newQuestions).map(function (k) {
                return quiz._getQuestionData(JSON.parse(ls.getItem('ut:lecture0')), k).then(function (qnData) {
                    test.deepEqual(qnData, newQuestions[k]);
                });
            }));
        });

    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};
//TODO: Test that Other parameters can be modified, e.g. title.

module.exports.test_setQuestionAnswer = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];
    var startTime = Math.round((new Date()).getTime() / 1000) - 1;

    return this.defaultLecture(quiz).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, []));

    // Fail to answer question, should get a null for the student answer
    }).then(function (args) {
        var lec = JSON.parse(ls.getItem('ut:lecture0'));
        test.equal(lec.answerQueue.length, 1);
        test.ok(lec.answerQueue[0].answer_time > startTime);
        test.equal(typeof lec.answerQueue[0].student_answer, "object");
        test.equal(lec.answerQueue[0].student_answer, null);
        test.equal(typeof lec.answerQueue[0].selected_answer, "object");
        test.equal(lec.answerQueue[0].selected_answer, null);

    // Add a tutorial with a template question
    }).then(function (args) {
        return quiz.insertTutorial('ut:tmpltutorial', 'UT template qn tutorial', [
            {
                "answerQueue": [],
                "questions": [
                    {"uri": "ut:tmplqn0", "online_only": false},  // NB: Would normally be true
                ],
                "settings": { "hist_sel": 0 },
                "uri":"ut:lecture0",
                "question_uri":"ut:tmpltutorial:all-questions",
            },
        ], {
            "ut:tmplqn0": {
                "_type": "template",
                "title": "Write a question about fish",
                "hints": "<div class=\"ttm-output\">You could ask something about their external appearance</div>",
                "example_text": "How many toes?",
                "example_explanation": "why would they have toes?'",
                "example_explanation": "why would they have toes?'",
                "example_choices": ["4", "5"],
                "student_answer": {},
            },
        });
    }).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});

    // When dealing with template questions, should decode form data
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        test.equal(args.a.question_type, "template");
        return(setAns(quiz, [
            { name: "text", value: "How many toes?"},
            { name: "choice_0", value: "1"},
            { name: "choice_1", value: "4"},
            { name: "choice_2", value: "A zillion"},
            { name: "choice_2_correct", value: "on"},
            { name: "explanation", value: "Lots of toes!"},
        ]));
    }).then(function (args) {
        test.deepEqual(args.answerData, {}) // No answerdata for template questions
        test.equal(args.a.correct, true);
        test.deepEqual(args.a.student_answer, {
            choices: [
                { answer: '1', correct: false },
                { answer: '4', correct: false },
                { answer: 'A zillion', correct: true }
            ],
            text: 'How many toes?',
            explanation: 'Lots of toes!'
        });

    // When dealing with template questions, should decode form data
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        test.equal(args.a.question_type, "template");
        return(setAns(quiz, [
            { name: "text", value: "How many $toes$?"},
            { name: "choice_2", value: "A zillion"},
            { name: "choice_0", value: "1"},
            { name: "choice_0_correct", value: "yay"},
            { name: "choice_1", value: "4"},
            { name: "choice_1_correct", value: "true"},
            { name: "explanation", value: "Lots of toes!"},
        ]));
    }).then(function (args) {
        test.equal(args.a.correct, true);
        test.deepEqual(args.a.student_answer, {
            choices: [
                { answer: '1', correct: true },
                { answer: '4', correct: true },
                { answer: 'A zillion', correct: false }
            ],
            text: 'How many $toes$?',
            explanation: 'Lots of toes!'
        });

    // No answer should still result in null
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        test.equal(args.a.question_type, "template");
        return(setAns(quiz, []));
    }).then(function (args) {
        test.deepEqual(args.answerData, {})
        test.equal(args.a.correct, false);
        test.deepEqual(args.a.student_answer, null);
        return(args);

    // Reworking a question should result in null too
    }).then(function (args) {
        return quiz.insertTutorial('ut:tmpltutorial', 'UT template qn tutorial', [
            {
                "answerQueue": [],
                "questions": [
                    {"uri": "ut:tmplqn0", "online_only": false},  // NB: Would normally be true
                ],
                "settings": { "hist_sel": 0 },
                "uri":"ut:lecture0",
                "question_uri":"ut:tmpltutorial:all-questions-more",
            },
        ], {
            "ut:tmplqn0": {
                "_type": "template",
                "title": "Write a question about fish",
                "hints": "<div class=\"ttm-output\">You could ask something about their external appearance</div>",
                "example_text": "How about a simple sum?",
                "example_explanation": "why would they have toes?'",
                "example_choices": ["4", "5"],
                "student_answer": {text: "<div>What's 1+1?</div>", choices: []},
            },
        });
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        test.equal(args.a.question_type, "template");
        return(setAns(quiz, []));
    }).then(function (args) {
        test.equal(args.a.correct, null);
        test.deepEqual(args.a.student_answer, null);
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        test.equal(args.a.question_type, "template");
        return(setAns(quiz, [
            { name: "text", value: "How many toes?"},
            { name: "choice_0", value: "1"},
            { name: "choice_1", value: "4"},
            { name: "choice_2", value: "A zillion"},
            { name: "choice_2_correct", value: "on"},
            { name: "explanation", value: "Lots of toes!"},
        ]));
    }).then(function (args) {
        test.equal(args.a.correct, null);
        test.deepEqual(args.a.student_answer.text, "How many toes?");

    // Add a tutorial with a usergenerated question
    }).then(function (args) {
        return quiz.insertTutorial('ut:ugtutorial', 'UT template qn tutorial', [
            {
                "answerQueue": [],
                "questions": [
                    {"uri": "ut:ugqn0", "online_only": false},  // NB: Would normally be true
                ],
                "settings": { "hist_sel": 0 },
                "uri":"ut:lecture0",
                "question_uri":"ut:lecture0:all-questions",
            },
        ], {
            "ut:ugqn0": {
                "_type": "usergenerated",
                "question_id": 999,
                "text": "Riddle me this.",
                "choices": ["Yes", "No"],
                "shuffle": [0, 1],
                "answer": {
                    "correct": [0],
                    "explanation": "It'd be boring otherwise"
                }
            },
        });
    }).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'}, function () { });

    // Fetch a usergenerated question and answer it, should be marked but not "answered"
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        return(setAns(quiz, [
            { name: "answer", value: args.a.ordering.indexOf(0).toString() }
        ]));
    }).then(function (args) {
        test.equal(args.answerData.explanation, "It'd be boring otherwise")
        test.ok(!args.a.hasOwnProperty("correct"));
        test.ok(!args.a.hasOwnProperty("answer_time"));
        test.deepEqual(args.a.student_answer, { choice: 0 });

        // Could have only ordered the questions 2 ways
        if (args.a.ordering[0] === 0) {
            test.deepEqual(args.a.ordering, [0, 1]);
            test.deepEqual(args.a.ordering_correct, [true, false]);
        } else {
            test.deepEqual(args.a.ordering, [1, 0]);
            test.deepEqual(args.a.ordering_correct, [false, true]);
        }
        return(args);

    // Try again with a comment, even empty should be properly answered
    }).then(function (args) {
        return(setAns(quiz, [
            { name: "answer", value: args.a.ordering.indexOf(0).toString() },
            { name: "comments", value: "" },
        ]));
    }).then(function (args) {
        test.ok(!args.a.hasOwnProperty("correct")); // NB: Never have correct
        test.ok(args.a.hasOwnProperty("answer_time"));
        test.deepEqual(args.a.student_answer, { choice: 0, comments: "" });

    // Start again, fill in everything
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        return(setAns(quiz, [
            { name: "answer", value: args.a.ordering.indexOf(1).toString() },
            { name: "comments", value: "Boo!" },
            { name: "rating", value: "50" },
        ]));
    }).then(function (args) {
        test.ok(!args.a.hasOwnProperty("correct")); // NB: Never have correct
        test.ok(args.a.hasOwnProperty("answer_time"));
        test.deepEqual(args.a.student_answer, { choice: 1, comments: "Boo!", rating: 50 });

    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_setQuestionAnswer_exam = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];
    var startTime = Math.round((new Date()).getTime() / 1000) - 1;

    newTutorial(quiz, "ut:tut0", { grade_algorithm: "ratiocorrect" }, [5, 10]).then(function () {
        return setCurLec(quiz, "ut:tut0", "ut:tut0:lec0");

    // Get a question and answer it incorrectly, score is 0 / 5 * 10
    }).then(function (args) { return(getQn(quiz, false));
    }).then(function (args) { return(setAns(quiz, chooseAnswer(args, false)));
    }).then(function (args) { test.deepEqual(args.a.grade_after, 0);

    // Get a question and answer it correctly, score is 1 / 5 * 10
    }).then(function (args) { return(getQn(quiz, false));
    }).then(function (args) { return(setAns(quiz, chooseAnswer(args, true)));
    }).then(function (args) { test.deepEqual(args.a.grade_after, 2);

    // Get a question and answer it correctly, score is 2 / 5 * 10
    }).then(function (args) { return(getQn(quiz, false));
    }).then(function (args) { return(setAns(quiz, chooseAnswer(args, true)));
    }).then(function (args) { test.deepEqual(args.a.grade_after, 4);

    // Get a question and answer it incorrectly, score is 2 / 5 * 10
    }).then(function (args) { return(getQn(quiz, false));
    }).then(function (args) { return(setAns(quiz, chooseAnswer(args, false)));
    }).then(function (args) { test.deepEqual(args.a.grade_after, 4);

    // Switch lectures to one with 10 questions
    }).then(function (args) { return(setCurLec(quiz, "ut:tut0", "ut:tut0:lec1"));

    // Get a question and answer it correctly, score is 1 / 10 * 10
    }).then(function (args) { return(getQn(quiz, false));
    }).then(function (args) { return(setAns(quiz, chooseAnswer(args, true)));
    }).then(function (args) { test.deepEqual(args.a.grade_after, 1);

    // Get a question and answer it correctly, score is 2 / 10 * 10
    }).then(function (args) { return(getQn(quiz, false));
    }).then(function (args) { return(setAns(quiz, chooseAnswer(args, true)));
    }).then(function (args) { test.deepEqual(args.a.grade_after, 2);

    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/** Explanation delay should increase with incorrect questions */
module.exports.test_explanationDelay = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var startTime = Math.round((new Date()).getTime() / 1000) - 1;

    this.defaultLecture(quiz, {
        studytime_answeredfactor: '10', studytime_factor: '2', studytime_max: '1000',
    }).then(function (args) {
        return(getQn(quiz, false));

    // Get question wrong, already have a delay set
    }).then(function (args) {
        return(setAns(quiz, chooseAnswer(args, false)));
    }).then(function (args) {
        test.deepEqual(args.a.correct, false);
        test.deepEqual(args.a.explanation_delay, 2 + 0 * 10);
        return(getQn(quiz, false));

    // This increases with next question
    }).then(function (args) {
        return(setAns(quiz, chooseAnswer(args, false)));
    }).then(function (args) {
        test.deepEqual(args.a.correct, false);
        test.deepEqual(args.a.explanation_delay, 2 * 2 + 1 * 10);
        return(getQn(quiz, false));

    // Correct answer resets
    }).then(function (args) {
        return(setAns(quiz, chooseAnswer(args, true)));
    }).then(function (args) {
        test.deepEqual(args.a.correct, true);
        test.deepEqual(args.a.explanation_delay, 0 * 2 + 2 * 10);
        return(getQn(quiz, false));

    // Get it wrong, but took some time, delay isn't noticable
    }).then(function (args) {
        tk.travel(new Date((new Date()).getTime() + 50000));
        return(setAns(quiz, chooseAnswer(args, false)));
    }).then(function (args) {
        test.deepEqual(args.a.correct, false);
        test.deepEqual(args.a.explanation_delay, 0); // NB: Would be 1 * 2 + 3 * 10 - 50
        tk.reset();
        return(getQn(quiz, false));

    // Next time it is
    }).then(function (args) {
        tk.travel(new Date((new Date()).getTime() + 30000));
        return(setAns(quiz, chooseAnswer(args, false)));
    }).then(function (args) {
        test.deepEqual(args.a.correct, false);
        test.deepEqual(args.a.explanation_delay, 14); // NB: Would be 2 * 2 + 4 * 10 - 30
        tk.reset();
        return(getQn(quiz, false));

    }).then(function (args) {
        tk.reset();
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        tk.reset();
        test.done();
    });
};

/** We should get various strings encouraging users */
module.exports.test_gradeSummaryStrings = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];

    // Insert tutorial, no answers yet.
    return quiz.insertTutorial('ut:tutorial0', 'UT tutorial', [
        {
            "answerQueue": [],
            "questions": [
                {"uri": "ut:question0", "chosen": 20, "correct": 100},
                {"uri": "ut:question1", "chosen": 40, "correct": 100},
                {"uri": "ut:question2", "chosen": 40, "correct": 100},
            ],
            "settings": {
                "hist_sel": 0,
                "award_lecture_aced":  1024,
                "award_tutorial_aced": 10960, // NB: these values are mSMLY, need rounding
            },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions",
        },
    ], this.utQuestions).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});

    // At start, we have no grade, but know how many SMLY we get,
    }).then(function (args) {
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.equal(grade_summary.practice, undefined);
        test.equal(grade_summary.practiceStats, undefined);
        test.equal(grade_summary.stats, undefined);
        test.equal(grade_summary.grade, undefined);
        test.equal(grade_summary.encouragement, 'Win up to 1 SMLY if you ace this lecture, potential bonus 11 SMLY for acing whole tutorial');
        return(getQn(quiz, false));

    // Answer some questions, should see our grade
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return quiz.lectureGradeSummary().then(function (grade_summary) {
            test.equal(grade_summary.practice, undefined);
            test.equal(grade_summary.practiceStats, undefined);
            test.equal(grade_summary.stats, 'Answered 0 questions, 0 correctly.');
            test.equal(grade_summary.grade, 'Your grade: 0');
            test.equal(grade_summary.encouragement, 'Win up to 1 SMLY if you ace this lecture, potential bonus 11 SMLY for acing whole tutorial');
            return(setAns(quiz, chooseAnswer(args, true)));
        });
    }).then(function (args) {
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.equal(grade_summary.practice, undefined);
        test.equal(grade_summary.practiceStats, undefined);
        test.equal(grade_summary.stats, 'Answered 1 questions, 1 correctly.');
        test.equal(grade_summary.grade, 'Your grade: 3.5');
        test.equal(grade_summary.encouragement, 'If you get the next question right: 6');

    }).then(function (args) {
        return(getQn(quiz, true));
    }).then(function (args) {
        return quiz.lectureGradeSummary().then(function (grade_summary) {
            test.equal(grade_summary.practice, "Practice mode");
            test.equal(grade_summary.practiceStats, "Answered 0 practice questions, 0 correctly.");
            test.equal(grade_summary.stats, 'Answered 1 questions, 1 correctly.');
            test.equal(grade_summary.grade, 'Your grade: 3.5');
            test.equal(grade_summary.encouragement, 'Win up to 1 SMLY if you ace this lecture, potential bonus 11 SMLY for acing whole tutorial');
            return(setAns(quiz, chooseAnswer(args, false)));
        });
    }).then(function (args) {
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.equal(grade_summary.practice, "Practice mode");
        test.equal(grade_summary.practiceStats, "Answered 1 practice questions, 0 correctly.");

    // Stop it and tidy up
    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/** lastEight should return last relevant questions */
module.exports.test_gradeSummaryAwardEncouragement = function (test) {
    var quiz = new Quiz(new MockLocalStorage(), new MockAjaxApi());

    // An answerQueue with no grade on it yet, so the award branch is the one
    // that speaks - see _gradeSummary()
    function encouragement(settings) {
        return quiz._gradeSummary({ answerQueue: [{}], settings: settings }).encouragement;
    }

    // Both awards worth having: both halves of the sentence
    test.equal(
        encouragement({ award_lecture_aced: 1024, award_tutorial_aced: 10960 }),
        'Win up to 1 SMLY if you ace this lecture, potential bonus 11 SMLY for acing whole tutorial'
    );

    // A bonus of nothing is not promised. NB: The backend hands these over
    // as strings, and "0" is truthy - which is why the test is numeric.
    test.equal(
        encouragement({ award_lecture_aced: "1024", award_tutorial_aced: "0" }),
        'Win up to 1 SMLY if you ace this lecture'
    );
    test.equal(
        encouragement({ award_lecture_aced: "1024" }),
        'Win up to 1 SMLY if you ace this lecture',
        'and neither is one nobody mentioned'
    );

    // ...and with nothing to win for the lecture either, nothing is said
    test.equal(encouragement({ award_lecture_aced: "0", award_tutorial_aced: "10960" }), undefined);
    test.equal(encouragement({}), undefined);

    test.done();
};

module.exports.test_gradeSummarylastEight = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];

    // Insert tutorial, no answers yet.
    return quiz.insertTutorial('ut:tutorial0', 'UT tutorial', [
        {
            "answerQueue": [],
            "questions": [
                {"uri": "ut:question0", "chosen": 20, "correct": 100},
                {"uri": "ut:question1", "chosen": 40, "correct": 100},
                {"uri": "ut:question2", "chosen": 40, "correct": 100},
            ],
            "settings": { "hist_sel": 0 },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions",
        },
    ], this.utQuestions).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});

    // lastEight returns nothing
    }).then(function (args) {
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.deepEqual(grade_summary.lastEight, []);

    // Answer some questions
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.equal(grade_summary.lastEight.length, 3);
        test.equal(grade_summary.lastEight[0].uri, assignedQns[2].uri);
        test.equal(grade_summary.lastEight[1].uri, assignedQns[1].uri);
        test.equal(grade_summary.lastEight[2].uri, assignedQns[0].uri);

    // Unanswered questions don't count
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.equal(grade_summary.lastEight.length, 3);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.equal(grade_summary.lastEight.length, 4);
        test.equal(grade_summary.lastEight[3].uri, assignedQns[0].uri);

    // Practice questions don't count
    }).then(function (args) {
        return(getQn(quiz, true));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, true));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a);
        return(setAns(quiz, 0));
    }).then(function (args) {
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.equal(grade_summary.lastEight.length, 5);
        test.equal(grade_summary.lastEight[0].uri, assignedQns[6].uri);
        test.equal(grade_summary.lastEight[1].uri, assignedQns[3].uri);
        test.equal(grade_summary.lastEight[2].uri, assignedQns[2].uri);
        test.equal(grade_summary.lastEight[3].uri, assignedQns[1].uri);
        test.equal(grade_summary.lastEight[4].uri, assignedQns[0].uri);

    // Old questions don't count
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a); return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a); return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a); return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a); return(setAns(quiz, 0));
    }).then(function (args) {
        return(getQn(quiz, false));
    }).then(function (args) {
        assignedQns.push(args.a); return(setAns(quiz, 0));
    }).then(function (args) {
        return quiz.lectureGradeSummary();
    }).then(function (grade_summary) {
        test.equal(grade_summary.lastEight.length, 8);
        test.equal(grade_summary.lastEight[0].uri, assignedQns[11].uri);
        test.equal(grade_summary.lastEight[1].uri, assignedQns[10].uri);
        test.equal(grade_summary.lastEight[2].uri, assignedQns[9].uri);
        test.equal(grade_summary.lastEight[3].uri, assignedQns[8].uri);
        test.equal(grade_summary.lastEight[4].uri, assignedQns[7].uri);
        test.equal(grade_summary.lastEight[5].uri, assignedQns[6].uri);
        test.equal(grade_summary.lastEight[6].uri, assignedQns[3].uri);
        test.equal(grade_summary.lastEight[7].uri, assignedQns[2].uri);
    }).then(function (args) {
        test.done();
    });
};

/** Should update question count upon answering questions */
module.exports.test_questionUpdate  = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [], qnBefore;

    // Emulate old onSuccess interface
    function gnq(opts, onSuccess) {
        quiz.getNewQuestion(opts).then(function (args) {
            onSuccess(args.qn, args.a);
        })
    }
    function sqa(opts, onSuccess) {
        quiz.setQuestionAnswer(opts).then(function (args) {
            onSuccess(args.a, args.answerData);
        })
    }

    // Turn questions into a hash for easy finding
    function qnHash() {
        var out = {};
        JSON.parse(ls.getItem('ut:lecture0')).questions.map(function (qn) {
            out[qn.uri] = {"chosen": qn.chosen, "correct": qn.correct};
        });
        return out;
    }

    // Insert tutorial, no answers yet.
    return quiz.insertTutorial('ut:tutorial0', 'UT tutorial', [
        {
            "answerQueue": [],
            "questions": [
                {"uri": "ut:question0", "chosen": 20, "correct": 100},
                {"uri": "ut:question1", "chosen": 40, "correct": 100},
                {"uri": "ut:question2", "chosen": 40, "correct": 100},
            ],
            "settings": { "hist_sel": 0 },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions",
        },
    ], this.utQuestions).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});
    }).then(function (args) {
        qnBefore = qnHash();

        // Assign a question, should see jump in counts
        gnq({practice: true}, function(qn, a) {
            assignedQns.push(a);
            sqa([{name: "answer", value: 0}], function () {
                test.equal(
                    qnBefore[assignedQns[0].uri].chosen + 1,
                    qnHash()[assignedQns[0].uri].chosen
                );
                test.ok(
                    (qnBefore[assignedQns[0].uri].correct == qnHash()[assignedQns[0].uri].correct) ||
                    (qnBefore[assignedQns[0].uri].correct + 1 == qnHash()[assignedQns[0].uri].correct)
                );
            });
        });

    }).then(function (args) {
        tk.reset();
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_setCurrentLecture_practiceAllowed = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    return quiz.insertTutorial('ut:tutorial0', 'UT tutorial', [
        {
            "uri":"ut:lecture0",  "question_uri":"ut:lecture0:all-questions",
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ],
            // Unlimited practicing
            "settings": { 'practice_after': 0, 'practice_batch': Infinity },
        }, {
            "uri":"ut:lecture1",  "question_uri":"ut:lecture1:all-questions",
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ],
            // Unlimited practicing, once we get to 10 questions
            "settings": { 'practice_after': 5, 'practice_batch': Infinity },
        }, {
            "uri":"ut:lecture2",  "question_uri":"ut:lecture2:all-questions",
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ],
            // 1 practice question per 2 real questions
            "settings": { 'practice_after': 2, 'practice_batch': 3 },
        },
    ], this.utQuestions).then(function () {

        // Lecture0 always allows practice questions
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});
    }).then(function (args) {
        test.equal(args.practiceAllowed, Infinity);
    }).then(function (args) {
        // Answer a practice question
        return getQn(quiz, true).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        // setQuestionAnswer says infinity too
        test.equal(args.practiceAllowed, Infinity);

        // Lecture1 allows practice questions once we get to 5
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture1'});
    }).then(function (args) {
        test.equal(args.practiceAllowed, 0);
        // getQn refuses to get practice questions
        return getQn(quiz, true).then(function () { test.fail(); }).catch(function (err) {
            test.ok(err.message.indexOf("No practice questions left") > -1);
        });
    }).then(function (args) {
        // Still not allowed after 4 real questions
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, 0);
    }).then(function (args) {
        // The fifth goes to infinity
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, Infinity);
        // Doesn't change with practice
        return getQn(quiz, true).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, Infinity);

        // Lecture2 allows practice questions once we get to 2
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture2'});
    }).then(function (args) {
        test.equal(args.practiceAllowed, 0);
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, 0);
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, 3);
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, 3);
        return getQn(quiz, false).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, 6);  // NB: We roll-over
        // Use them up with practice questions
        return getQn(quiz, true).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, 5);
        return getQn(quiz, true).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, 4);
        return getQn(quiz, true).then(setAns.bind(null, quiz, 0));
    }).then(function (args) {
        test.equal(args.practiceAllowed, 3);

    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * getNewQuestion records what happened to the ad it offered on the entry
  * for the question that followed it - see ANSWERCHAIN.rst 2
  */
module.exports.test_adSuccess = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    aa.uuid = UT_UUID;

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    // ad_prob 1, so the dice never take the decision out of our hands
    return this.defaultLecture(quiz, { hist_sel: '0', ad_prob: '1' }).then(function () {
        setTwAds(true);
        return getQn(quiz, false);

    // An ad was shown and dismissed before this question
    }).then(function () {
        test.equal(aq().length, 1);
        test.strictEqual(aq()[0].ad_success, true);

        // ...and the chain covers it, so it is not ours to revise later
        test.strictEqual(answerchain.entryFields(aq()[0]).ad_success, true);
        return setAns(quiz, 0);

    }).then(function () {
        setTwAds(false);
        return getQn(quiz, false);

    // An ad was due for this one and didn't show
    }).then(function () {
        test.equal(aq().length, 2);
        test.strictEqual(aq()[1].ad_success, false);
        test.strictEqual(aq()[0].ad_success, true, 'the sealed entry is left alone');
        test.done();

    })['catch'](function (err) {
        test.fail(err);
        test.done();
    });
};

/**
  * The two ways an entry says no ad was shown, which are not the same claim:
  * null for a device that has ads and skipped one, nothing at all for a
  * device with no ad layer - see ANSWERCHAIN.rst 2
  */
module.exports.test_adSuccess_notShown = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var self = this;

    aa.uuid = UT_UUID;

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    // No twAds, as the standalone web build leaves it
    return this.defaultLecture(quiz, { hist_sel: '0', ad_prob: '1' }).then(function () {
        return getQn(quiz, false);

    }).then(function () {
        test.ok(!aq()[0].hasOwnProperty('ad_success'),
            'no ad layer, so the entry says nothing about ads');
        test.ok(!answerchain.entryFields(aq()[0]).hasOwnProperty('ad_success'),
            'and the chain hashes it exactly as it did before the field existed');

        // A device that does have ads, on a lecture that shows them rarely
        // enough that this question got none
        ls.removeItem('ut:lecture0');
        setTwAds(true);
        return self.defaultLecture(quiz, { hist_sel: '0', ad_prob: '0' });

    }).then(function () {
        return getQn(quiz, false);

    }).then(function () {
        test.strictEqual(aq()[0].ad_success, null, 'ads available, just not this time');
        test.done();

    })['catch'](function (err) {
        test.fail(err);
        test.done();
    });
};

/**
  * An ad is per question, not per time the student opens one. Abandoning a
  * question and coming back to it doesn't buy them another interstitial.
  */
module.exports.test_adSuccess_notOfferedTwice = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var ads;

    aa.uuid = UT_UUID;

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    return this.defaultLecture(quiz, { hist_sel: '0', ad_prob: '1' }).then(function () {
        ads = setTwAds(true);
        return getQn(quiz, false);

    // Walk away without answering, and come back to it
    }).then(function () {
        test.equal(ads.offered, 1, 'an ad for the question when it was served');
        ads = setTwAds(true);
        return getQn(quiz, false);

    }).then(function () {
        test.equal(aq().length, 1, 'the same question, not a new allocation');
        test.equal(ads.offered, 0, 'and no second ad for it');
        test.strictEqual(aq()[0].ad_success, true);

        // Answering it and moving on is a different question, so that one
        // gets an ad of its own
        return setAns(quiz, 0);
    }).then(function () {
        ads = setTwAds(true);
        return getQn(quiz, false);

    }).then(function () {
        test.equal(aq().length, 2);
        test.equal(ads.offered, 1);
        test.done();

    })['catch'](function (err) {
        test.fail(err);
        test.done();
    });
};

/**
  * Only a *viewed* ad stops another being offered - one that failed showed
  * the student nothing. So a question can be offered one again, and
  * ad_success moves up to true if that one shows: what the field answers is
  * whether an ad preceded this answer.
  */
module.exports.test_adSuccess_upgradesToViewed = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var ads;

    aa.uuid = UT_UUID;

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    return this.defaultLecture(quiz, { hist_sel: '0', ad_prob: '1' }).then(function () {
        ads = setTwAds(false);
        return getQn(quiz, false);

    // An ad was due and didn't appear, so nothing interrupted them
    }).then(function () {
        test.equal(ads.offered, 1);
        test.strictEqual(aq()[0].ad_success, false);

        // Come back to it with the ads working
        ads = setTwAds(true);
        return getQn(quiz, false);

    }).then(function () {
        test.equal(aq().length, 1, 'still the same question');
        test.equal(ads.offered, 1, 'a failed ad is no reason not to try again');
        test.strictEqual(aq()[0].ad_success, true, 'and now one has been seen');

        // ...and that is as far as it moves. ad_prob is still 1, so an ad
        // would be offered now if anything but the viewed one stopped it
        ads = setTwAds(true);
        return getQn(quiz, false);

    }).then(function () {
        test.equal(ads.offered, 0, 'true is the end of it');
        test.strictEqual(aq()[0].ad_success, true);
        test.done();

    })['catch'](function (err) {
        test.fail(err);
        test.done();
    });
};

/**
  * ...and nothing walks ad_success backwards. An ad that wasn't due this time
  * doesn't overwrite the record of one that was due and failed.
  */
module.exports.test_adSuccess_notDowngraded = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    aa.uuid = UT_UUID;

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    return this.defaultLecture(quiz, { hist_sel: '0', ad_prob: '1' }).then(function () {
        setTwAds(false);
        return getQn(quiz, false);

    }).then(function () {
        test.strictEqual(aq()[0].ad_success, false);

        // Come back when the dice say no ad at all
        setAdProb(ls, '0');
        setTwAds(true);
        return getQn(quiz, false);

    }).then(function () {
        test.equal(aq().length, 1, 'still the same question');
        test.strictEqual(aq()[0].ad_success, false,
            'an ad was due for this question once, and that is worth keeping');
        test.done();

    })['catch'](function (err) {
        test.fail(err);
        test.done();
    });
};

/**
  * getNewQuestion seals the answer the student has just moved on from into
  * the answer chain - see ANSWERCHAIN.rst 4
  */
module.exports.test_sealAnswers = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var queue, studentRoot, firstLink;

    // As registration left it: an identity for the chain to hang off
    aa.uuid = UT_UUID;

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    return this.defaultLecture(quiz).then(function (args) {
        return getQn(quiz, false);

    // An allocation on its own isn't sealed: it isn't answered yet
    }).then(function (args) {
        test.equal(aq().length, 1);
        test.equal(aq()[0].prev_sha, undefined);
        return setAns(quiz, 0);

    // Answered, but we only seal once the student moves on from it
    }).then(function (args) {
        test.equal(aq()[0].prev_sha, undefined);
        return getQn(quiz, false);

    }).then(function (args) {
        queue = aq();
        test.equal(queue.length, 2);
        // The first entry follows the student's root, and nothing else
        test.equal(typeof queue[0].prev_sha, 'string');
        test.equal(queue[1].prev_sha, undefined);
        return answerchain.rootHash(quiz.ajaxApi.studentUuid(), 'ut:lecture0');

    }).then(function (root) {
        studentRoot = root;
        test.equal(aq()[0].prev_sha, studentRoot);
        return answerchain.linkHash(studentRoot, aq()[0]);

    // The next entry follows the first, by the link we don't store
    }).then(function (link) {
        firstLink = link;
        return setAns(quiz, 0);
    }).then(function (args) {
        return getQn(quiz, false);
    }).then(function (args) {
        queue = aq();
        test.equal(queue.length, 3);
        test.equal(queue[1].prev_sha, firstLink);
        test.notEqual(queue[1].prev_sha, studentRoot);

        // Carrying on with the unanswered question reseals nothing
        return getQn(quiz, false);
    }).then(function (args) {
        test.equal(aq().length, 3);
        test.equal(aq()[0].prev_sha, studentRoot);
        test.equal(aq()[1].prev_sha, firstLink);
        test.equal(aq()[2].prev_sha, undefined);

        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/** The identity outlives a sync, so chains stay comparable */
module.exports.test_sealAnswersStudentRoot = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    // As registration left it, which is where every identity comes from
    aa.uuid = UT_UUID;

    return this.defaultLecture(quiz).then(function (args) {
        // A server sync replaces the subscription table wholesale, which is
        // why neither the identity nor its settings are kept in there
        quiz.ls.setItem('_subscriptions', {children: []});
        test.equal(quiz.ajaxApi.studentUuid(), UT_UUID);

        // ajaxApi and quizlib share one localStorage in the app, so both keys
        // sit among the lectures the collector walks. NB: The uuid is stored
        // raw rather than as JSON, ajaxApi owning it.
        ls.setItem('_student_uuid', UT_UUID);
        quiz.ls.setItem('_student_registration', {settings: {hist_sel: '0.5'}});

        // ...and the collector knows to leave them alone
        return quiz.removeUnusedObjects();
    }).then(function (removed) {
        test.ok(removed.indexOf('_student_uuid') === -1, removed.join(','));
        test.ok(removed.indexOf('_student_registration') === -1, removed.join(','));
        test.equal(ls.getItem('_student_uuid'), UT_UUID);
        test.deepEqual(quiz._studentSettings(), {hist_sel: '0.5'});

        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * A chain hangs off the root its lecture carries, which is the root the
  * student could have worked out, but the server's copy of it
  */
module.exports.test_sealAnswersLectureRoot = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var root = 'a'.repeat(64);

    aa.uuid = UT_UUID;

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    return this.defaultLecture(quiz).then(function (args) {
        // As syncLecture() copies it off a sync reply. NB: Not the root this
        // lecture derives to, so there's no doubt which one was used
        var lec = quiz.ls.getItem('ut:lecture0');

        lec.root_sha = root;
        quiz.ls.setItem('ut:lecture0', lec);
        return getQn(quiz, false);
    }).then(function (args) {
        return setAns(quiz, 0);
    }).then(function (args) {
        return getQn(quiz, false);
    }).then(function (args) {
        test.equal(aq()[0].prev_sha, root, 'what we were told, not what we can work out');
        return answerchain.rootHash(quiz.ajaxApi.studentUuid(), 'ut:lecture0');
    }).then(function (derived) {
        test.notEqual(derived, root, 'the two really are different values');

        // ...and with nothing registered, there is nobody to tell us, so we
        // work it out - which is test_sealAnswers
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/**
  * Sealing needs an identity, and only registration brings one: a
  * deployment with nobody to register with chains nothing
  */
module.exports.test_sealAnswersWithoutAnIdentity = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    // NB: No aa.uuid, i.e. nothing has registered us
    return this.defaultLecture(quiz).then(function (args) {
        return getQn(quiz, false);
    }).then(function (args) {
        return setAns(quiz, 0);
    }).then(function (args) {
        // Moving on would seal the answer, if there were a root to seal it to
        return getQn(quiz, false);
    }).then(function (args) {
        test.equal(aq().length, 2);

        // Unsealed, rather than sealed to a root we made up: a backend that
        // cares keeps it and marks it unattested, which is the gap
        // ANSWERCHAIN.rst 4.2 describes, and the Plone backend ignores it
        test.equal(aq()[0].prev_sha, undefined);
        test.equal(aq()[1].prev_sha, undefined);

        // ...and once registration has said who we are, there is a root
        aa.uuid = UT_UUID;
        return setAns(quiz, 0);
    }).then(function (args) {
        return getQn(quiz, false);
    }).then(function (args) {
        return answerchain.rootHash(UT_UUID, 'ut:lecture0');
    }).then(function (root) {
        // Nothing has been synced, so the queue is still ours to seal: the
        // walk takes in the answer that predates the identity as well, and
        // the chain starts where it would have
        test.equal(aq()[0].prev_sha, root);
        return answerchain.linkHash(root, aq()[0]);
    }).then(function (link) {
        test.equal(aq()[1].prev_sha, link);
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

/** A synced entry is the server's copy of itself, so it isn't ours to seal */
module.exports.test_sealAnswersSkipsSynced = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    aa.uuid = UT_UUID;

    function aq() {
        return JSON.parse(ls.getItem('ut:lecture0')).answerQueue;
    }

    return this.defaultLecture(quiz).then(function (args) {
        return getQn(quiz, false);
    }).then(function (args) {
        return setAns(quiz, 0);
    }).then(function (args) {
        // Pretend the answer got synced before we sealed it, as happens when
        // the student stops drilling instead of asking for another question
        var lec = JSON.parse(ls.getItem('ut:lecture0'));

        lec.answerQueue[0].synced = true;
        ls.setItem('ut:lecture0', JSON.stringify(lec));
        return getQn(quiz, false);
    }).then(function (args) {
        test.equal(aq()[0].prev_sha, undefined);
        return setAns(quiz, 0);
    }).then(function (args) {
        return getQn(quiz, false);

    // The entry after the gap hangs off the student root again, rather than
    // claiming to follow something it can't see
    }).then(function (args) {
        return answerchain.rootHash(quiz.ajaxApi.studentUuid(), 'ut:lecture0').then(function (root) {
            test.equal(aq()[1].prev_sha, root);
        });
    }).then(function () {
        test.done();
    })['catch'](function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_getNewQuestion = function (test) {
    var self = this;
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi(), promise;
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];
    var startTime = Math.round((new Date()).getTime() / 1000) - 1;

    return quiz.insertTutorial('ut:tutorial0', 'UT tutorial', [
        {
            "answerQueue": [],
            "questions": [
                {"uri": "ut:question0", "chosen": 20, "correct": 100},
                {"uri": "ut:question1", "chosen": 40, "correct": 100},
                {"uri": "ut:question2", "chosen": 40, "correct": 100},
            ],
            "settings": { "hist_sel": '0' },
            "uri":"ut:lecture0",
            "question_uri":"ut:lecture0:all-questions",
        },
        {
            "answerQueue": [],
            "questions": [
                {"uri": "ut:question-a", "chosen": 20, "correct": 100, "online-only": "true"},
            ],
            "settings": { "hist_sel": '0' },
            "uri":"ut:lecture-online",
            "question_uri":"ut:lecture0:all-questions",
        },
    ], self.utQuestions).then(function () {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});
    }).then (function () {
        return quiz.getNewQuestion({practice: false});
    }).then(function (args) {
        var qn = args.qn, a = args.a,
            fixedOrdering = Array.apply(null, {length: qn.choices.length}).map(Number.call, Number);

        assignedQns.push(a);
        // Question data has been set up
        test.equal(a.synced, false);
        if (qn.shuffle.length < qn.choices.length) {
             // Not shuffling everything, so last item should always be last question.
             qn.shuffle[qn.shuffle.length - 1] = 2;
        }
        test.deepEqual(
            a.ordering.slice(0).sort(),  // NB: Slice first to avoid modifying entry
            fixedOrdering
        );
        test.ok(a.quiz_time > startTime);
        test.equal(a.allotted_time, 582);
        test.equal(a.allotted_time, a.remaining_time);

        // Question data has URI inside
        test.equal(a.uri, qn.uri);

        // Counts have all started at 0
        test.equal(a.lec_answered, 0);
        test.equal(a.lec_correct, 0);
        test.equal(a.practice_answered, 0);
        test.equal(a.practice_answered, 0);

        // Pass some time, then request the same question again.
        tk.travel(new Date((new Date()).getTime() + 3000));
        test.notEqual(startTime, Math.round((new Date()).getTime() / 1000) - 1);
        test.equal(JSON.parse(ls.getItem('ut:lecture0')).answerQueue.length, 1);

        return quiz.getNewQuestion({practice: false}).then(function (args) {
            var new_qn = args.qn, new_a = args.a;

            // No question answered, so just get the same one back.
            test.deepEqual(a.uri, new_a.uri);
            test.deepEqual(a.ordering, new_a.ordering);
            test.equal(JSON.parse(ls.getItem('ut:lecture0')).answerQueue.length, 1);
            test.equal(a.allotted_time, new_a.remaining_time + 3); //3s have passed

            // Answer it, get new question
            return quiz.setQuestionAnswer([{name: "answer", value: 0}]);
        });

    }).then(function (args) {
        return quiz.getNewQuestion({practice: false});
    }).then(function (args) {
        var qn = args.qn, a = args.a;

        test.equal(JSON.parse(ls.getItem('ut:lecture0')).answerQueue.length, 2);

        // Time has advanced
        test.equal(assignedQns[assignedQns.length - 1].quiz_time, a.quiz_time - 3);

        // Counts have gone up
        test.equal(a.lec_answered, 1);
        test.ok(a.lec_correct <= a.lec_answered);
        test.equal(a.practice_answered, 0);
        test.equal(a.practice_correct, 0);

        // Answer, get practice question
        return quiz.setQuestionAnswer([{name: "answer", value: 0}]);
    }).then(function (args) {
        return quiz.getNewQuestion({practice: true});
    }).then(function (args) {
        var qn = args.qn, a = args.a;

        test.equal(JSON.parse(ls.getItem('ut:lecture0')).answerQueue.length, 3);

        // Counts have gone up (but for question we answered)
        test.equal(a.lec_answered, 2);
        test.ok(a.lec_correct <= a.lec_answered);
        test.equal(a.practice_answered, 0);
        test.equal(a.practice_correct, 0);

        // Answer it, practice counts go up
        return quiz.setQuestionAnswer([{name: "answer", value: 0}]);
    }).then(function (args) {
        var qn = args.qn, a = args.a;

        test.equal(a.lec_answered, 3);
        test.ok(a.lec_correct <= a.lec_answered);
        test.equal(a.practice_answered, 1);
        test.ok(a.practice_correct <= a.practice_answered);

    
    // Fetch an online question 
    }).then (function () {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture-online'});
    }).then (function () {
        promise = quiz.getNewQuestion({practice: false});
        return aa.waitForQueue(["GET ut:question-a 0"]);

    // Returning a fail should result in another attempt
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 0', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 1"]);

    // Return actual promise which should get us a question
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 1', self.utQuestions["ut:question0"]);
        return promise;
    }).then (function (args) {
        test.equal(args.qn.text, '<div>The symbol for the set of all irrational numbers is... (a)</div>');
        return quiz.setQuestionAnswer([{name: "answer", value: 0}]);

    // If we keep failing, eventually the error bubbles up.
    }).then (function () {
        promise = quiz.getNewQuestion({practice: false});
        return aa.waitForQueue(["GET ut:question-a 2"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 2', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 3"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 3', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 4"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 4', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 5"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 5', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 6"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 6', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 7"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 7', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 8"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 8', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 9"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 9', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 10"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 10', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 11"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 11', new Error ("Go away"));
        return aa.waitForQueue(["GET ut:question-a 12"]);
    }).then (function (args) {
        aa.setResponse('GET ut:question-a 12', new Error ("Go away now!"));
        return promise.then(function() { test.fail() }).catch(function (err) {
            test.equal(err.message, "Go away now!");
        }).then(function () {
            return aa.waitForQueue([]);
        });

    }).then(function (args) {
        tk.reset();
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_getNewQuestion_redirect = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    // Create a question that references another question
    return this.defaultLecture(quiz, undefined, {
        "ut:question0": { uri: "ut:question0a", text: "Question 0a", choices: [], shuffle: [0], answer: {}},
        "ut:question1": { uri: "ut:question1a", text: "Question 1a", choices: [], shuffle: [0], answer: {}},
        "ut:question2": { uri: "ut:question2a", text: "Question 2a", choices: [], shuffle: [0], answer: {}},
    }).then(function (args) {

    // Fetch question
    }).then(function (args) {
        return(getQn(quiz, false));

    // Should get back one of the question(x)a URIs
    }).then(function (args) {
        test.equal(args.qn.uri, args.a.uri);
        test.equal(args.qn.uri.slice(-1), "a");

    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_setCurrentLecture = function (test) {
    var self = this;
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];
    var startTime = Math.round((new Date()).getTime() / 1000) - 1;

    test.ok(!quiz.isLectureSelected());
    this.defaultLecture(quiz);
    quiz.insertTutorial('ut:tutorial0', 'UT tutorial 0', [
        {
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture0t0",
            "title":"UT Lecture 0 (no answers)",
        },
        {
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture1",
            "title":"UT Lecture 1 (no answers)",
        },
        {
            "answerQueue": [ { practice: true} ],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture-currentpract",
            "title":"UT Lecture: Currently practicing",
        },
        {
            "answerQueue": [ { practice: false} ],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture-currentreal",
            "title":"UT Lecture: Currently real",
        },
        {
            //NB: answerQueue created for us
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture0t1",
            "title":"UT Lecture 0 (from tutorial 1)",
        },
    ], self.utQuestions).then(function (args) {
        try {
            quiz.setCurrentLecture({});
            test.fail();
        } catch(err) {
           test.equal(err.message, "lecUri parameter required");
        }

        quiz.setCurrentLecture({'lecUri': 'wibble'}).then(function () { test.fail(); }).catch(function (err) {
            test.equal(err.message, "Unknown lecture: wibble");
        });
    
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture1'});
    }).then(function (args) {
        test.ok(quiz.isLectureSelected());
        test.equal(args.continuing, false); // No previous questions allocated
        test.equal(args.lecUri, 'ut:lecture1');
        test.equal(args.lecTitle, 'UT Lecture 1 (no answers)');

    // Can fetch from other tutorials
    }).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0t1'});
    }).then(function (args) {
        test.equal(args.continuing, false); // No previous questions allocated
        test.equal(args.lecUri, 'ut:lecture0t1');
        test.equal(args.lecTitle, 'UT Lecture 0 (from tutorial 1)');

    // Continuing shows when currently in a practice or real question
    }).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture-currentreal'});
    }).then(function (args) {
        test.equal(args.continuing, 'real');
        test.equal(args.lecUri, 'ut:lecture-currentreal');
        test.equal(args.lecTitle, 'UT Lecture: Currently real');
    }).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture-currentpract'});
    }).then(function (args) {
        test.equal(args.continuing, 'practice');
        test.equal(args.lecUri, 'ut:lecture-currentpract');
        test.equal(args.lecTitle, 'UT Lecture: Currently practicing');

    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_fetchSlides = function (test) {
    var self = this;
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi(), promise;
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];
    var startTime = Math.round((new Date()).getTime() / 1000) - 1;

    return quiz.insertTutorial('ut:tutorial0', 'UT tutorial 0', [
        {
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture0",
            "slide_uri": "http://slide-url-for-lecture0",
            "title":"UT Lecture 0 (no answers)",
        },
        {
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture1",
            "title":"UT Lecture 1 (no answers)",
        }
    ], self.utQuestions).then(function () {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});

    // Can get a URL for lecture0
    }).then(function (args) {
        promise = quiz.fetchSlides();
        return aa.waitForQueue(["GET http://slide-url-for-lecture0 0"]);
    }).then(function (args) {
        aa.setResponse('GET http://slide-url-for-lecture0 0', "<blink>hello</blink>");
        return promise;
    }).then(function (args) {
        // Returned our fake data
        test.deepEqual(args, "<blink>hello</blink>");

    // lecture1 doesn't have one
    }).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture1'});
    }).then(function (args) {
        return quiz.fetchSlides().then(function () { test.fail() }).catch(function (err) {
            test.equal(err, "tutorweb::error::No slides available!");
        });

    // Stop it and tidy up
    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_fetchReview = function (test) {
    var self = this;
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi(), promise;
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];
    var startTime = Math.round((new Date()).getTime() / 1000) - 1;

    return quiz.insertTutorial('ut:tutorial0', 'UT tutorial 0', [
        {
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture0",
            "slide_uri": "http://slide-url-for-lecture0",
            "title":"UT Lecture 0 (no review URI)",
        },
        {
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture1",
            "review_uri": "http://review-url-for-lecture1",
            "title":"UT Lecture 1 (with a review)",
        }
    ], self.utQuestions).then(function () {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture0'});

    // lecture0 doesn't have reviews
    }).then(function (args) {
        return quiz.fetchReview().then(function () { test.fail() }).catch(function (err) {
            test.equal(err, "tutorweb::error::No review available!");
        });

    // lecture1 has a URL that can be fetched
    }).then(function (args) {
        return quiz.setCurrentLecture({'lecUri': 'ut:lecture1'});
    }).then(function (args) {
        promise = quiz.fetchReview();
        return aa.waitForQueue(["GET http://review-url-for-lecture1 0"]);
    }).then(function (args) {
        aa.setResponse('GET http://review-url-for-lecture1 0', {camels: "yes"});
        return promise;
    }).then(function (args) {
        // Returned our fake data
        test.deepEqual(args, {camels: "yes"});

    // Stop it and tidy up
    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_updateAward = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];
    var startTime;

    return quiz.insertTutorial('ut://tutorial0/camels/badgers/thing', 'UT tutorial 0', [
        {
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture0",
            "slide_uri": "http://slide-url-for-lecture0",
            "title":"UT Lecture 0 (no answers)",
        },
    ], {}).then(function () {
        startTime = Math.round((new Date()).getTime() / 1000) - 1;

    // Fetch without Smileycoin address
    }).then(function (args) {
        var promise = quiz.updateAward(null);
        test.deepEqual(aa.getQueue(), [
            'POST /@@quizdb-student-award 0',
        ]);
        aa.setResponse('POST /@@quizdb-student-award 0', {"things": true});
        return promise;

    }).then(function (args) {
        // Returned our fake data
        test.deepEqual(args, {"things": true});
        return true;

    // Fetch with Smileycoin address, no captcha does the same
    }).then(function (args) {
        var promise = quiz.updateAward("WallEt");
        test.deepEqual(aa.getQueue(), [
            'POST /@@quizdb-student-award 1',
        ]);
        // ...because Plone refuses a claim with no reCAPTCHA response, so
        // the wallet is dropped and a look at the balance is what's left
        test.deepEqual(
            aa.data['POST /@@quizdb-student-award 1'],
            {"walletId": null, captchaResponse: undefined}
        );
        aa.setResponse('POST /@@quizdb-student-award 1', {"things": true});
        return promise;

    }).then(function (args) {
        // Returned our fake data
        test.deepEqual(args, {"things": true});
        return true;

    // Fetch with Smileycoin address and captcha
    }).then(function (args) {
        var promise = quiz.updateAward("WaLlEt", "12345");
        test.deepEqual(aa.getQueue(), [
            'POST /@@quizdb-student-award 2',
        ]);
        test.deepEqual(
            aa.data['POST /@@quizdb-student-award 2'],
            {"walletId": 'WaLlEt', captchaResponse: '12345'}
        );
        aa.setResponse('POST /@@quizdb-student-award 2', {"things": false});
        return promise;

    }).then(function (args) {
        // Returned our fake data
        test.deepEqual(args, {"things": false});
        return true;

    // Stop it and tidy up
    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_updateAward_backendHasItsOwnEndpoint = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);

    // An app build talks to the sync backend, where the award view has been
    // ported to an endpoint of its own
    setTwConfig({ syncUri: '/sync' });
    aa.syncTo = '/sync';

    return Promise.resolve().then(function () {
        var promise = quiz.updateAward("WaLlEt", "12345");
        test.deepEqual(aa.getQueue(), [
            'POST award 0',
        ]);
        test.deepEqual(
            aa.data['POST award 0'],
            {"walletId": 'WaLlEt', captchaResponse: '12345'}
        );
        aa.setResponse('POST award 0', {"coin_available": 11000});
        return promise;

    }).then(function (args) {
        test.deepEqual(args, {"coin_available": 11000});
        return true;

    // ...and a claim with no reCAPTCHA response is still a claim
    }).then(function (args) {
        var promise = quiz.updateAward("WaLlEt");
        test.deepEqual(aa.getQueue(), [
            'POST award 1',
        ]);
        // The wallet survives, where against Plone it would be dropped:
        // this backend has no captcha to satisfy, and the app could not
        // produce a response if it had
        test.deepEqual(
            aa.data['POST award 1'],
            {"walletId": 'WaLlEt', captchaResponse: undefined}
        );
        aa.setResponse('POST award 1', {"coin_available": 0, "tx_id": 'abc123'});
        return promise;

    }).then(function (args) {
        test.deepEqual(args, {"coin_available": 0, "tx_id": 'abc123'});
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};

module.exports.test_updateUserDetails = function (test) {
    var ls = new MockLocalStorage();
    var aa = new MockAjaxApi();
    var quiz = new Quiz(ls, aa);
    var i, assignedQns = [];
    var startTime;

    return quiz.insertTutorial('ut://tutorial0/camels/badgers/thing', 'UT tutorial 0', [
        {
            "answerQueue": [],
            "questions": [ {"uri": "ut:question0", "chosen": 20, "correct": 100} ], "settings": {},
            "uri":"ut:lecture0",
            "slide_uri": "http://slide-url-for-lecture0",
            "title":"UT Lecture 0 (no answers)",
        },
    ], {}).then(function () {
        startTime = Math.round((new Date()).getTime() / 1000) - 1;

    // Fetch without data
    }).then(function (args) {
        var promise = quiz.updateUserDetails(null);
        test.deepEqual(aa.getQueue(), [
            'POST /@@quizdb-student-updatedetails 0',
        ]);
        aa.setResponse('POST /@@quizdb-student-updatedetails 0', {"things": true});
        return promise;

    }).then(function (args) {
        // Returned our fake data
        test.deepEqual(args, {"things": true});
        return true;

    // Fetch with data
    }).then(function (args) {
        var promise = quiz.updateUserDetails({email: "bob@geldof.com"});
        test.deepEqual(aa.getQueue(), [
            'POST /@@quizdb-student-updatedetails 1',
        ]);
        test.deepEqual(
            aa.data['POST /@@quizdb-student-updatedetails 1'],
            {email: "bob@geldof.com"}
        );
        aa.setResponse('POST /@@quizdb-student-updatedetails 1', {"things": false});
        return promise;

    }).then(function (args) {
        // Returned our fake data
        test.deepEqual(args, {"things": false});
        return true;

    // Stop it and tidy up
    }).then(function (args) {
        test.done();
    }).catch(function (err) {
        console.log(err.stack);
        test.fail(err);
        test.done();
    });
};
