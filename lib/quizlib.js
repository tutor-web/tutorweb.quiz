/*jslint nomen: true, plusplus: true, browser:true, todo:true, regexp: true */
/*global require, module, Promise, Set */
var answerchain = require('tutorweb-quizlib/src/answerchain.js');
var iaalib = new (require('tutorweb-quizlib/src/iaa.js'))();
require('es6-promise').polyfill();
var shuffle = require('knuth-shuffle').knuthShuffle;
var JSONLocalStorage = require('./jsonls');
var SeededLocalStorage = require('./seededls');
var getSetting = require('tutorweb-quizlib/src/settings.js').getSetting;

/**
  * Main quiz object
  *  rawLocalStorage: Browser local storage object
  */
module.exports = function Quiz(rawLocalStorage, ajaxApi) {
    "use strict";
    this.lecUri = null;
    this.ajaxApi = ajaxApi;
    // NB: Through SeededLocalStorage, which keeps bundled content out of
    // local storage and puts it back on the way out - see seededls.js
    this.ls = new SeededLocalStorage(new JSONLocalStorage(rawLocalStorage, function (k) {
        return k.indexOf('quizdb-get-question') > -1;
    }), ajaxApi);

    // Return last member of array, or null
    function arrayLast(a) {
        return 0 < a.length ? a[a.length - 1] : null;
    }

    // Return current time, in seconds
    function curTime() {
        return Math.round((new Date()).getTime() / 1000);
    }

    // Turn subscription structure into flat list of URIs
    function lectureUrisFromSubscription(s) {
        if (s.uri) {
            return [s.uri];
        }
        if (s.children) {
            // Flatten array-of-arrays to an array
            return [].concat.apply([], s.children.map(lectureUrisFromSubscription));
        }
        return [];
    }

    // Return true iff every answerQueue item has been synced
    function isSynced(lecture) {
        var i;
        for (i = 0; i < lecture.answerQueue.length; i++) {
            if (!lecture.answerQueue[i].synced) {
                return false;
            }
        }
        return true;
    }

    // Return number of practice questions student would be allowed to do, 0..Infinity
    function practiceAllowed(curLec) {
        var aq = curLec.answerQueue,
            settings = curLec.settings,
            answers_real = aq.filter(function (a) { return a && !a.practice; }).length,
            rv;

        // Work out number of questions we're allowed to do
        rv = getSetting(settings, 'practice_after', 0);
        if (rv === 0) {
            return Infinity; // Always allowed to practice
        }
        rv = Math.floor(answers_real / rv);
        if (!isFinite(rv) || rv === 0) {
            // x/0, i.e. at start and there's a non-zero limit
            // or not enough questions answered yet
            return 0;
        }
        rv = rv * getSetting(settings, 'practice_batch', Infinity);

        // Subtract practice questions already done
        return Math.max(rv - (aq.length - answers_real), 0);
    }

    /** Return promise to deep array of lectures and their URIs */
    this.getAvailableLectures = function () {
        var self = this;

        return Promise.resolve().then(function () {
            return Promise.all([
                self._getSubscriptions(false),
                ajaxApi.listCached(),
            ]);
        }).then(function (args) {
            // Get all mentioned lectures, get info about them
            var lectureInfo = {}, lsItems = {}, subscriptions = args[0], cache_uris = args[1];

            // Form a list of all things in localstorage
            self.ls.listItems().map(function (k) {
                lsItems[k] = true;
            });

            // Does this lecture have everything it needs to be offline?
            // NB: False for a bundled lecture, which has no question_uri for
            // the cache to hold - as it always has been
            function isOffline(l) {
                var i;

                if (cache_uris.length === 0) {
                    return false;
                }

                for (i = 0; i < l.questions.length; i++) {
                    if (l.questions[i].online_only) {
                        return false;
                    }
                }

                return cache_uris.has(l.question_uri);
            }

            // NB: Only the lectures something is stored for: nothing to
            // summarise otherwise, and an empty table is how page_start.js
            // tells that none are loaded yet. skipQuestions, so drawing the
            // start page doesn't read every lecture in the table
            return Promise.all(lectureUrisFromSubscription(subscriptions).filter(function (uri) {
                return !!self.ls.getItem(uri);
            }).map(function (uri) {
                return self.ls.getLecture(uri, {
                    missingOkay: true,
                    skipQuestions: true,
                }).then(function (l) {
                    var gradeSummary = self._gradeSummary(l);

                    lectureInfo[uri] = {
                        "grade": (gradeSummary.stats || '') + (gradeSummary.grade ? '\n' + gradeSummary.grade : ''),
                        "synced": isSynced(l),
                        "offline": isOffline(l),
                    };
                });
            })).then(function () {
                return {
                    subscriptions: subscriptions,
                    lectures: lectureInfo,
                };
            });
        });
    };

    /**
      * Register with the server, keeping what it tells us.
      *
      * A lecture bundled with the app has no settings, we fetch global
      * settings from the server at this point and stash them aside to inject
      * later.
      */
    this.registerStudent = function () {
        var self = this,
            existing = self.ls.getItem('_student_registration');

        if (existing) {
            // Registered already, so there is nothing to ask and no reason
            // to need a network to start up
            return Promise.resolve(existing);
        }

        // NB: No catch. The only call we make is a first registration, and
        // that one failing is not something to carry on from.
        // NB: AjaxApi is responsible for shuttling the student UUID back/forth
        return self.ajaxApi.registerStudent({
            // NB: Seconds, as curTime() gives them to the answer queue - the
            // same clock, so the readings can be compared
            client_time: curTime()
        }).then(function (reg) {
            if (reg) {
                self.ls.setItem('_student_registration', reg);
            }
            return reg;
        });
    };

    /** Have we managed to register yet? */
    this.isRegistered = function () {
        if ((window.twConfig || {}).syncUri) {
            return !!this.ls.getItem('_student_registration');
        }

        // Nothing to do for Plone backend, so always true
        return true;
    };

    /** What registration told us, or {} if we have never managed to */
    this._studentRegistration = function () {
        return this.ls.getItem('_student_registration') || {};
    };

    /** The settings registration got us, for lectures that arrive without any */
    this._studentSettings = function () {
        return this._studentRegistration().settings || {};
    };

    /** Get the subscriptions table */
    this._getSubscriptions = function (missingOkay) {
        var self = this,
            subs = self.ls.getItem('_subscriptions');

        if (subs) {
            return Promise.resolve(subs);
        }

        if (missingOkay) {
            subs = {children: []};
            self.ls.setItem('_subscriptions', subs);
            return Promise.resolve(subs);
        }

        return Promise.reject(new Error("No subscriptions table"));
    };

    /** Form a promise-chain that fetches the lecture at the start and sets it at the end */
    this._withLecture = function (lecUri, work, missingOkay) {
        var self = this, lec;

        return self.ls.getLecture(lecUri || self.lecUri, {
            missingOkay: missingOkay,
        }).then(function (lecture) {
            lec = lecture;  // Store it in our function scope
            return Promise.resolve(lecture);
        }).then(work).then(function (rv) {
            var uri = lec.uri;

            delete lec.uri;
            self.ls.setLecture(uri, lec);
            return rv;
        });
    };

    /** Set the current lecture */
    this.setCurrentLecture = function (params) {
        var self = this;

        if (!params || !params.lecUri) {
            throw new Error("lecUri parameter required");
        }
        this.lecUri = params.lecUri;

        return self.ls.getLecture(self.lecUri).then(function (lecture) {
            var lastAns = arrayLast(lecture.answerQueue);
            self.lecUri = lecture.uri;
            iaalib.gradeAllocation(lecture.settings, lecture.answerQueue, lecture);

            return {
                a: lastAns,
                continuing: (lastAns && !lastAns.answer_time ? lastAns.practice ? 'practice' : 'real' : false),
                lecUri: lecture.uri,
                lecTitle: lecture.title,
                practiceAllowed: practiceAllowed(lecture),
            };
        });
    };

    /** True iff a lecture is selected on the current page */
    this.isLectureSelected = function () {
        return !!this.lecUri;
    };

    /**
      * Seal any answered entries of (curLecture) into the answer chain.
      *
      * An entry is sealed once it has been answered: the device is done
      * writing the fields the chain covers (ANSWERCHAIN.rst 2), so what it
      * follows can be recorded and won't change. getNewQuestion is where that
      * happens, being the point the student moves on from it.
      *
      * All an entry stores is prev_sha, the link of the entry before it. Its
      * own link isn't kept, being derivable from prev_sha and the entry - the
      * next entry's prev_sha is where it ends up. A synced entry is the
      * server's copy and not ours to seal, so a chain starts afresh after one
      * of those. See ANSWERCHAIN.rst 4.
      */
    this._sealAnswers = function (curLecture) {
        var self = this,
            aq = curLecture.answerQueue;

        // What entry (i) follows: the link of the entry before it, or this
        // chain's root if there is nothing to follow
        function chainPrev(i) {
            var pred = i > 0 ? aq[i - 1] : null;

            if (pred && pred.prev_sha) {
                return answerchain.linkHash(pred.prev_sha, pred);
            }
            if (curLecture.root_sha) {
                // The root the server sent with this lecture. We could work
                // the same value out, but theirs is what our next sync will
                // be checked against (ANSWERCHAIN.rst 4.1), so it wins.
                return Promise.resolve(curLecture.root_sha);
            }
            if (!self.ajaxApi.studentUuid()) {
                // /register hasn't returned an identity yet
                return Promise.resolve(null);
            }
            // Nobody has told us, e.g. a bundled lecture we have yet to sync
            return answerchain.rootHash(
                self.ajaxApi.studentUuid(),
                curLecture.uri
            );
        }

        return aq.reduce(function (p, a, i) {
            if (a.synced || !a.answer_time || a.prev_sha) {
                // The server's, not finished, or sealed already
                return p;
            }

            return p.then(function () {
                // NB: Asked for here rather than when this chain of promises
                // was built - the entry before may have been sealed a step ago
                return chainPrev(i);
            }).then(function (prev) {
                if (prev) {
                    a.prev_sha = prev;
                }
            });
        }, Promise.resolve());
    };

    /** Choose a new question from the current lecture */
    this.getNewQuestion = function (opts) {
        var self = this;

        // Try (attempts) times to call fn, expecting a promise
        function tryRepeatedly(fn, attempts) {
            return fn()['catch'](function (err) {
                if (attempts > 0) {
                    return tryRepeatedly(fn, attempts - 1);
                }
                throw err;
            });
        }

        return self._withLecture(null, function (curLecture) {
            // The last answer can't change now, so seal it into the chain
            // before allocating the question that will follow it.
            // NB: Before the ad rather than after, so that what the ad
            // resolves with can be the value this chain carries rather than
            // something held in a variable beside it. Nothing is persisted
            // until _withLecture saves the lecture at the end, so the two
            // orderings are indistinguishable from outside
            return self._sealAnswers(curLecture).then(function () {
                var lastAns = arrayLast(curLecture.answerQueue);

                // Coming back to a question that was abandoned after its ad:
                // they have sat through one for this question already, so
                // don't ask again. A recorded false or null showed them
                // nothing, so those go back into the draw below
                if (lastAns && !lastAns.answer_time && lastAns.ad_success === true) {
                    return lastAns.ad_success;
                }

                // Show an interstitial, if this is a build that has them and
                // the dice say so. What it resolves with is recorded on the
                // entry for the question that follows - true ad viewed,
                // false ad failed/blocked, null not showing one this time,
                // undefined no ad layer at all. See ANSWERCHAIN.rst 2
                return new Promise(function (resolve) {
                    if (!window.twAds) {
                        // Not built with ads, so there was nothing to show.
                        // NB: undefined rather than null, so an entry from
                        // the standalone web deployment says nothing about
                        // ads instead of claiming one was skipped
                        resolve(undefined);
                    } else if (!(Math.random() < getSetting(curLecture.settings, 'ad_prob', 0.3))) {
                        // Ads available, but not this time
                        resolve(null);
                    } else {
                        window.twAds.showInterstitial().then(resolve);
                    }
                });
            }).then(function (adSuccess) { return tryRepeatedly(function () {  // Repeatedly try assigning a new question, until one works
                var a, lastAns = arrayLast(curLecture.answerQueue);

                if (lastAns && !lastAns.answer_time) {
                    // Last question wasn't answered, carry on answering
                    a = lastAns;
                    // ad_success only ever moves towards true: a viewed ad
                    // stops another being offered above, so nothing can take
                    // it back off true, and an ad that failed or wasn't due
                    // this time doesn't overwrite one that did show. Every
                    // write is before the entry is answered, and so before
                    // anything can seal it. See ANSWERCHAIN.rst 2
                    if (adSuccess === true || (adSuccess !== undefined && !a.hasOwnProperty('ad_success'))) {
                        a.ad_success = adSuccess;
                    }
                    return self._getQuestionData(curLecture, a.uri).then(function (qn) {
                        // NB: Not storing allocation in answerqueue again
                        return {qn: qn, a: a};
                    });
                }

                if (opts.practice && !practiceAllowed(curLecture)) {
                    throw new Error('No practice questions left');
                }

                // Fetch a new question
                a = iaalib.newAllocation(curLecture, opts || {});
                if (adSuccess !== undefined) {
                    a.ad_success = adSuccess;
                }
                a.lec_answered = lastAns && lastAns.lec_answered ? lastAns.lec_answered : 0;
                a.lec_correct = lastAns && lastAns.lec_correct ? lastAns.lec_correct : 0;
                a.practice_answered = lastAns && lastAns.practice_answered ? lastAns.practice_answered : 0;
                a.practice_correct = lastAns && lastAns.practice_correct ? lastAns.practice_correct : 0;
                return self._getQuestionData(curLecture, a.uri).then(function (qn) {
                    // Store new allocation in answerQueue
                    curLecture.answerQueue.push(a);
                    return {qn: qn, a: a};
                });
            }, 10).then(function (args) {
                var qn = args.qn, a = args.a;

                a.uri = qn.uri; // The fetch question data might be slightly different
                a.question_type = qn._type; // NB: The alloc has allocType as _type, question type is different.

                if (qn._type !== 'template') {
                    // Generate ordering, field value -> internal value
                    a.ordering = a.ordering || shuffle((qn.shuffle || []).slice(0));
                    while (a.ordering.length < qn.choices.length) {
                        // Pad out ordering with missing items on end
                        //NB: Assuming that you can't have fixed items anywhere else for now.
                        a.ordering.push(a.ordering.length);
                    }
                }
                a.quiz_time = a.quiz_time || curTime();
                a.synced = false;
                a.remaining_time = a.allotted_time;
                if (a.allotted_time && a.quiz_time) {
                    a.remaining_time -= curTime() - a.quiz_time;
                }

                return {qn: qn, a: a};
            }); });
        });
    };

    /** Returns a promise with the question data, either from localstorage or HTTP */
    this._getQuestionData = function (curLecture, uri, cachedOkay) {
        var p, self = this;

        if (!self._lastFetched) {
            self._lastFetched = {};
        }

        if (cachedOkay && uri && self._lastFetched.uri === uri) {
            // Pull question of in-memory cache
            // NB: Not just for efficiency, ensures answer compares same UG question
            return Promise.resolve(self._lastFetched.question);
        }

        // Get all-question data, keep in memory
        if (!curLecture.question_uri) {
            // A seeded lecture has no all-questions bundle to fetch: its
            // questions came with the app, and are fetched below one at a
            // time as the drill asks for them.
            p = Promise.resolve({});
        } else if (self._lastFetched && self._lastFetched.all_questions && self._lastFetched.question_uri === curLecture.question_uri) {
            p = Promise.resolve(self._lastFetched.all_questions);
        } else {
            p = ajaxApi.getCachedJson(curLecture.question_uri, { timeout: 60 * 1000 }).then(function (data) {
                self._lastFetched.question_uri = curLecture.question_uri;
                self._lastFetched.all_questions = data;
                return data;
            });
        }

        p = p.then(function (all_qns) {
            // Not sure why, but some students have a null all_questions, try and recover.
            // Possibly a Safari bug?
            if (all_qns) {
                return all_qns;
            }
            return ajaxApi.getJson(curLecture.question_uri, { timeout: 60 * 1000 }).then(function (data) {
                self._lastFetched.question_uri = curLecture.question_uri;
                self._lastFetched.all_questions = data;
                return data;
            });
        });

        if (uri === undefined) {
            // Pre-warming question cache, don't need to do anything more
            return p;
        }

        // Fetch question data
        return p.then(function (all_qns) {
            if (!all_qns) {
                throw new Error("No questions fetched for " + self._lastFetched.question_uri);
            }
            if (all_qns[uri]) {
                // Question in all-questions cache
                if (!all_qns[uri].uri) {
                    all_qns[uri].uri = uri;
                }
                return all_qns[uri];
            }
            // contentUrl(), because a seeded lecture has no all-questions
            // bundle (above) and every question it asks for is one of the
            // files the app shipped with
            return self.ajaxApi.getJson(self.ajaxApi.contentUrl(uri)).then(function (qn) {
                // Stash question for using later
                // NB: Not just for efficiency, ensures answer compares same UG question
                if (!qn.uri) {
                    qn.uri = uri;
                }
                self._lastFetched.uri = qn.uri;
                self._lastFetched.question = qn;
                return qn;
            });
        });
    };

    /** User has selected an answer */
    this.setQuestionAnswer = function (formData) {
        var self = this;

        return self._withLecture(null, function (curLecture) {
            var a = arrayLast(curLecture.answerQueue);

            // Fetch question off answer queue, add answer
            a.answer_time = curTime();
            a.form_data = formData;
            a.synced = false;

            // Get question data and mark
            return self._getQuestionData(curLecture, a.uri, true).then(function (qn) {
                var answerData = !qn.hasOwnProperty('answer') ? {}
                               : typeof qn.answer === 'string' ? JSON.parse(window.atob(qn.answer))
                               : qn.answer;

                // Generate array showing which answers were correct
                if (a.hasOwnProperty('ordering')) {
                    a.ordering_correct = a.ordering.map(function (v) {
                        return answerData.correct.indexOf(v) > -1;
                    });
                }

                if (a.question_type === 'template') {
                    a.student_answer = { "choices": [] };
                    a.form_data.map(function (val) {
                        var parts, k = val.name, v = val.value;
                        if (k === 'text') {
                            a.student_answer.text = v;
                        } else if (k === 'explanation') {
                            a.student_answer.explanation = v;
                        } else if (k.match(/^choice_\d+/)) {
                            parts = k.split('_');
                            if (a.student_answer.choices[parts[1]] === undefined) {
                                a.student_answer.choices[parts[1]] = { answer: "", correct: false };
                            }
                            if (parts.length === 2) {
                                a.student_answer.choices[parts[1]].answer = v;
                            } else if (parts[2] === "correct" && v) {
                                a.student_answer.choices[parts[1]].correct = true;
                            }
                        } else {
                            throw new Error('Unknown form element ' + k);
                        }
                    });
                    // If there's no question, then assume that it's skipped
                    if (!a.student_answer.text) {
                        a.student_answer = null;
                    }
                    // When re-working a question, don't get graded. Otherwise correct iff they didn't skip
                    a.correct = qn.student_answer && qn.student_answer.text ? null : a.student_answer !== null;
                } else if (qn._type === 'usergenerated') {
                    a.question_id = qn.question_id;

                    // Map question rating into student answer, if available
                    a.student_answer = {};
                    a.form_data.map(function (d) {
                        if (d.name === 'rating') {
                            a.student_answer.rating = parseInt(d.value, 10);
                        } else if (d.name === 'comments') {
                            a.student_answer.comments = d.value;
                        } else if (d.name === 'answer') {
                            a.selected_answer = d.value;
                            a.student_answer.choice = typeof (a.ordering[d.value]) === "number" ? a.ordering[d.value] : null;
                            //NB: We don't set correct, to weasel out of being graded
                        }
                    });

                    if (!a.student_answer.hasOwnProperty('comments')) {
                        // Not rated yet, so clear answer_time to stop it being synced
                        delete a.answer_time;
                    }
                } else {
                    // Find student answer in the form_data
                    a.selected_answer = null;
                    a.student_answer = null;
                    a.form_data.map(function (d) {
                        if (d.name === 'answer') {
                            a.selected_answer = d.value;
                            a.student_answer = typeof (a.ordering[d.value]) === "number" ? a.ordering[d.value] : null;
                        }
                    });

                    // Student correct iff their answer is in list
                    a.correct = answerData.correct.indexOf(a.student_answer) > -1;

                    // Update question with new counts
                    curLecture.questions.map(function (qn) {
                        if (a.uri === qn.uri) {
                            qn.chosen += 1;
                            qn.correct += a.correct ? 1 : 0;
                        }
                    });
                }

                // Check how long a student should have spent on this question, delay the explanation by the difference
                a.explanation_delay = iaalib.questionStudyTime(curLecture.settings, curLecture.answerQueue);
                if (a.explanation_delay > 0) {
                    a.explanation_delay = Math.max(a.explanation_delay - curTime() + a.quiz_time, 0);
                }

                // Set appropriate grade
                iaalib.gradeAllocation(curLecture.settings, curLecture.answerQueue, curLecture);
                a.lec_answered = (a.lec_answered || 0) + 1;
                a.lec_correct = (a.lec_correct || 0) + (a.correct ? 1 : 0);
                a.practice_answered = (a.practice_answered || 0) + (a.practice ? 1 : 0);
                a.practice_correct = (a.practice_correct || 0) + (a.practice && a.correct ? 1 : 0);

                return {
                    a: a,
                    answerData: answerData,
                    practiceAllowed: practiceAllowed(curLecture),
                    // If we've aced and theres a next lecture to go to, add URL
                    nextLecture: (a.grade_after >= 9.750 && curLecture.next_uri) ? curLecture.next_uri : null,
                };
            });
        });
    };

    /** Empty any local storage */
    this.clearStorage = function () {
        rawLocalStorage.clear();
        ajaxApi.clearCache();
    };

    /** Go through subscriptions, remove any lectures that don't have an owner */
    this.removeUnusedObjects = function () {
        var self = this,
            cacheContent = new Set(),
            lsContent = {};

        // Form object of everything in localStorage
        self.ls.listItems().map(function (k) {
            // NB: Keep the token and uuid set in ajaxApi, and what
            // registration told us - none of them belong to a lecture
            lsContent[k] = k === 'tw-jwt-token'
                    || k === '_student_uuid'
                    || k === '_student_registration' ? 1 : 0;
        });

        return Promise.resolve().then(function () {
            return self._getSubscriptions(false);
        }).then(function (subscriptions) {
            lsContent._subscriptions++;

            // Extract lecture URIs
            // NB: skipQuestions - this counts what is in local storage, and
            // a bundled lecture's questions are files of the app's
            return Promise.all(lectureUrisFromSubscription(subscriptions).map(function (uri) {
                lsContent[uri]++;

                return self.ls.getLecture(uri, {
                    missingOkay: true,
                    skipQuestions: true,
                }).then(function (l) {
                    // All-questions should be in ajaxApi cache
                    cacheContent.add(l.question_uri);

                    // Remove questions (tidy up for backward compatibility)
                    l.questions.map(function (q) {
                        lsContent[q.uri]++;
                    });
                });
            }));
        }).then(function () {
            // Remove anything from the AjaxAPI cache
            return ajaxApi.removeUnusedCache(cacheContent);
        }).then(function () {
            var k, removedItems = [];

            // Remove anything where the refcount is still 0
            for (k in lsContent) {
                if (lsContent.hasOwnProperty(k) && lsContent[k] === 0) {
                    removedItems.push(k);
                    self.ls.removeItem(k);
                }
            }
            return removedItems;
        });
    };

    /** Insert tutorial directly into localStorage, for testing */
    this.insertTutorial = function (tutId, tutTitle, lectures, questions) {
        var self = this;

        return this._getSubscriptions(true).then(function (subscriptions) {
            // NB: Wait for the cache writes, otherwise we report the tutorial
            // inserted before its questions are actually fetchable
            return Promise.all(lectures.map(function (l) {
                if (!l.title) {
                    l.title = "Lecture " + l.uri;
                }
                self.ls.setItem(l.uri, l);

                // Put all-questions into what should be fake Ajax request
                return self.ajaxApi.injectCache(l.question_uri, questions);
            })).then(function () {
                subscriptions.children.push({
                    id: tutId,
                    title: tutTitle,
                    children: lectures.map(function (l) { return { uri: l.uri, title: l.title }; }),
                });

                self.ls.setItem('_subscriptions', subscriptions);
            });
        });
    };

    // 3 queues, before-sync, current, and fresh-from-server
    function _queueMerge(preQ, currentQ, serverQ) {
        var totals = {};

        // Update a running total property
        function runningTotal(a, prop, extra) {
            if (totals.hasOwnProperty(prop)) {
                totals[prop] = totals[prop] + extra;
            } else {
                // First entry, so believe the entry if available
                totals[prop] = a[prop] || extra;
            }
            return totals[prop];
        }

        function syncingLength(aq) {
            var l = aq.length;
            while (l > 0 && !aq[l - 1].answer_time) {
                l -= 1;
            }
            return l;
        }

        // Queue: server-returned Q + unanswered questions from preQ
        return [].concat(serverQ, currentQ.slice(syncingLength(preQ))).map(function (a) {
            // Update running totals
            a.lec_answered = runningTotal(a, 'lec_answered', a.answer_time ? 1 : 0);
            a.lec_correct  = runningTotal(a, 'lec_correct',  a.correct ? 1 : 0);
            a.practice_answered = runningTotal(a, 'practice_answered', a.practice && a.answer_time ? 1 : 0);
            a.practice_correct  = runningTotal(a, 'practice_correct',  a.practice && a.correct ? 1 : 0);
            return a;
        });
    }

    /**
      * Sync the subscription table and everything within.
      *
      * Fetch the subscription table and sync all lectures. Registering
      * happens before this, as its own step in page_start.js: a lecture
      * needs the settings it draws.
      *
      * A bundled table says nothing about subscriptions, so lectureAdd /
      * lectureDel do nothing there - page_start.js doesn't offer them.
      *
      * opts can contain:
      * - syncForce: true ==> Sync lectures regardless of whether they seem to need it
      * - skipCleanup: true ==> Skip localstorage garbage collection
      * - lectureAdd: lecture URI to subscribe to
      * - lectureDel: lecture URI to remove subscription for
      * progressFn is a function called when something happens, with arguments
      * - opTotal: Number of operations
      * - opSucceeded: ...out of which this many have finished
      * - message: Message describing current state
     */
    this.syncSubscriptions = function (opts, progressFn) {
        var self = this,
            postData = {};

        // Apply promise-returning fn to values in batches of batchSize
        function batchPromise(values, batchSize, fn) {
            var p = Promise.resolve();

            function batchFn(batch) {
                return function () {
                    return Promise.all(batch.map(fn));
                };
            }

            while (values.length > 0) {
                p = p.then(batchFn(values.splice(0, batchSize)));
            }
            return p;
        }

        if (opts.lectureAdd) {
            postData.add_lec = opts.lectureAdd;
        }

        if (opts.lectureDel) {
            postData.del_lec = opts.lectureDel;
        }

        progressFn(3, 0, "Syncing subscriptions...");
        return self.ajaxApi.syncSubscriptions(postData).then(function (subscriptions) {
            self.ls.setItem('_subscriptions', subscriptions);
            if (!opts.skipCleanup && opts.lectureDel) {
                // Removing something, so tidy up now in case quota is full
                return self.removeUnusedObjects().then(function () {
                    return subscriptions;
                });
            }
            return subscriptions;
        }).then(function (subscriptions) {
            var lectureUris = lectureUrisFromSubscription(subscriptions),
                opSucceeded = 0,
                opTotal = lectureUris.length + 1;

            return batchPromise(lectureUris, 6, function (uri) {
                return self.syncLecture(uri, {
                    ifMissing: 'fetch',
                    syncForce: opts.syncForce,
                    skipQuestions: false,
                    skipCleanup: true,
                }, function (lecSucceeded, lecTotal, message) {
                    if (lecSucceeded === lecTotal) {
                        opSucceeded = opSucceeded + 1;
                    }
                    progressFn(opTotal, opSucceeded, uri + ": " + message);
                });
            }).then(function () {
                progressFn(opTotal - 1, opTotal, "Tidying up...");
                return opts.skipCleanup ? null : self.removeUnusedObjects();
            }).then(function () {
                progressFn(opTotal, opTotal, "Done");
            });
        });
    };

    /** Return promise that lecture is synced */
    this.syncLecture = function (lecUri, opts, progressFn) {
        var self = this,
            opTotal = 2 + (opts.skipQuestions ? 0 : 1);

        if (!progressFn) {
            progressFn = function () { return; };
        }
        if (!opts || opts === true) {
            opts = { syncForce: !!opts };
        }

        return self.ls.getLecture(lecUri || self.lecUri, {
            missingOkay: opts.ifMissing === 'fetch',
        }).then(function (preSyncLecture) {
            // NB: An empty question list means a lecture we don't hold, not
            // one that is empty - see ajaxApi.syncLecture()
            if (!opts.syncForce && preSyncLecture.questions.length > 0 && isSynced(preSyncLecture)) {
                // Nothing to do
                return;
            }
            progressFn(0, opTotal, "Fetching lecture...");

            return self.ajaxApi.syncLecture(preSyncLecture, { timeout: 60 * 1000 }).then(function (newLecture) {
                // Check it's for the same user
                if (preSyncLecture.user && preSyncLecture.user !== newLecture.user) {
                    throw new Error("tutorweb::error::You are trying to download a lecture as '" +
                        newLecture.user + "', but you were logged in previously as '" +
                        preSyncLecture.user + "'. Return to the menu and log out first.");
                }

                // Write out replacement lecture
                return self._withLecture(lecUri, function (curLecture) {
                    // Copy contents of newLec over curLec, since otherwise _withLecture won't update
                    Object.keys(newLecture).map(function (k) {
                        curLecture[k] = k === 'answerQueue'
                            ? _queueMerge(preSyncLecture.answerQueue, curLecture.answerQueue, newLecture.answerQueue)
                            : newLecture[k];
                    });
                    // Drill under the settings registration drew for us,
                    // the lecture's own winning where it has any: a bundled
                    // lecture arrives with 'hist_sel' alone, that one
                    // describing the lecture rather than a student, and the
                    // dump describes no particular student
                    curLecture.settings = Object.assign({}, self._studentSettings() || {}, curLecture.settings || {});
                    return newLecture;
                }, opts.ifMissing === 'fetch');
            }).then(function (curLecture) {
                if (opts.skipQuestions) {
                    return;
                }

                // Trigger the lecture data to be cached
                progressFn(1, opTotal, "Fetching questions...");
                return self._getQuestionData(curLecture);
            }).then(function () {
                progressFn(opTotal - 1, opTotal, "Tidying up...");
                return opts.skipCleanup ? null : self.removeUnusedObjects();
            }).then(function () {
                progressFn(opTotal, opTotal, "Done");
            });
        });
    };

    /** Return a promise call that gets the slides */
    this.fetchSlides = function (lecUri) {
        var self = this;

        return self.ls.getLecture(lecUri || self.lecUri).then(function (curLecture) {
            if (!curLecture.slide_uri) {
                throw "tutorweb::error::No slides available!";
            }
            return self.ajaxApi.getHtml(curLecture.slide_uri);
        });
    };

    /** Return a promise call that gets the review */
    this.fetchReview = function (lecUri) {
        var self = this;

        return self.ls.getLecture(lecUri || self.lecUri).then(function (curLecture) {
            if (!curLecture.review_uri) {
                throw "tutorweb::error::No review available!";
            }
            return self.ajaxApi.getHtml(curLecture.review_uri);
        });
    };

    /** Output a selection of summary strings on the given / current lecture */
    this._gradeSummary = function (lecture) {
        var i, a, currentGrade, out = {};

        if (!lecture) {
            throw new Error("No lecture Given");
        }
        a = arrayLast(lecture.answerQueue) || {};

        if (a.practice) {
            out.practice = "Practice mode";
            if (a.hasOwnProperty('practice_answered') && a.hasOwnProperty('practice_correct')) {
                out.practiceStats = "Answered " + a.practice_answered + " practice questions, " + a.practice_correct + " correctly.";
            }
        }

        if (a.hasOwnProperty('lec_answered') && a.hasOwnProperty('lec_correct')) {
            out.stats = "Answered " + (a.lec_answered - (a.practice_answered || 0)) + " questions, "
                      + (a.lec_correct - (a.practice_correct || 0)) + " correctly.";
        }

        if (a.hasOwnProperty('grade_after') || a.hasOwnProperty('grade_before')) {
            currentGrade = a.hasOwnProperty('grade_after') ? a.grade_after : a.grade_before;
            out.grade = "Your grade: " + currentGrade;
        }

        if (currentGrade >= 9.750) {
            out.encouragement = "You have aced this lecture!";
        } else if (a.grade_next_right && (a.grade_next_right > currentGrade)) {
            out.encouragement = "If you get the next question right: " + a.grade_next_right;
        } else if (getSetting(lecture.settings, 'award_lecture_aced', 0) > 0) {
            out.encouragement = "Win up to " + Math.round(getSetting(lecture.settings, 'award_lecture_aced', 0) / 1000) + " SMLY if you ace this lecture";
            if (getSetting(lecture.settings, 'award_tutorial_aced', 0) > 0) {
                out.encouragement += ", potential bonus " + Math.round(getSetting(lecture.settings, 'award_tutorial_aced', 0) / 1000) + " SMLY for acing whole tutorial";
            }
        }

        out.lastEight = [];
        for (i = lecture.answerQueue.length - 1; i >= 0 && out.lastEight.length < 8; i--) {
            if (lecture.answerQueue[i].answer_time && !lecture.answerQueue[i].practice) {
                out.lastEight.push(lecture.answerQueue[i]);
            }
        }

        return out;
    };

    /** Promise-wrapped version to get lecture first */
    this.lectureGradeSummary = function (lecUri) {
        var self = this;

        return self.ls.getLecture(lecUri || self.lecUri).then(function (curLecture) {
            return self._gradeSummary(curLecture);
        });
    };

    /** Return a promise, returning the current account balance **/
    this.updateAward = function (walletId, captchaResponse) {
        var self = this;

        // Plone refuses a claim without a reCAPTCHA response, so better to
        // show the balance than to ask and fail. The app's backend has no
        // such check and can't: the app is a WebView on a file:// origin,
        // where reCAPTCHA won't run. See the app-backend README.
        if (!(window.twConfig || {}).syncUri &&
                walletId && walletId !== '$$DONATE:EIAS' && !captchaResponse) {
            // No reCAPTCHA response, so just do a view
            walletId = null;
        }

        return self.ajaxApi.studentAward(
            { "walletId": walletId, "captchaResponse": captchaResponse }
        );
    };

    /** Return promise, returning (updated) student details */
    this.updateUserDetails = function (userDetails) {
        if ((window.twConfig || {}).seedSubscriptions) {
            // The app is anonymous, so nothing to do at this point, skip so usermenu carries on
            return Promise.resolve({});
        }
        return this.ajaxApi.postJson(
            '/@@quizdb-student-updatedetails',
            userDetails
        );
    };
};
