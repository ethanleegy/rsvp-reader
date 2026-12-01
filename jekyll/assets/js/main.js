const play = document.getElementById('togglePlay');

play.addEventListener('click', () => {
    toggleInterval();
});

var settings = {
    wordIndex: 0,
    speed: 250,
    wpm: 300,
    tempo: 1.0,
    playState: false,
    i: undefined, //Id for interval function. needed for the clearInterval function
    surroundingWords: 2
}

let timer;

var book = {}

//START Swipe config
const reader = document.getElementById("main");

let currentPage = document.getElementById("currentPage");
let incomingPage = document.getElementById("nextPage");

var prefixElement = currentPage.getElementsByClassName('prefix')[0].getElementsByClassName('letter')[0];
var fixElement = currentPage.getElementsByClassName('fix')[0].getElementsByClassName('letter')[0];
var suffixElement = currentPage.getElementsByClassName('suffix')[0].getElementsByClassName('letter')[0];

var preWord = currentPage.getElementsByClassName('prefix')[0].getElementsByClassName('otherWords')[0];
var sufWord = currentPage.getElementsByClassName('suffix')[0].getElementsByClassName('otherWords')[0];

var prefixElement_Next = incomingPage.getElementsByClassName('prefix')[0].getElementsByClassName('letter')[0];
var fixElement_Next = incomingPage.getElementsByClassName('fix')[0].getElementsByClassName('letter')[0];
var suffixElement_Next = incomingPage.getElementsByClassName('suffix')[0].getElementsByClassName('letter')[0];

var preWord_Next = incomingPage.getElementsByClassName('prefix')[0].getElementsByClassName('otherWords')[0];
var sufWord_Next = incomingPage.getElementsByClassName('suffix')[0].getElementsByClassName('otherWords')[0];

var wpmDisplay = document.getElementById('wpm').getElementsByClassName('value')[0]

wpmDisplay.innerHTML = settings.speed;

let startY = 0;
let currentY = 0;
let dragging = false;

reader.addEventListener("pointerdown", (event) => {

    startY = event.clientY;
    currentY = 0;
    dragging = true;

    currentPage.style.transition = "none";
    incomingPage.style.transition = "none";

    reader.setPointerCapture(event.pointerId);
});


reader.addEventListener("pointermove", (event) => {

    if (!dragging) {
        return;
    }

    currentY = event.clientY - startY;

    // Swiping UP
    if (currentY < 0) {

        currentPage.style.transform =
            `translateY(${currentY}px)`;

        incomingPage.style.transform =
            `translateY(calc(100% + ${currentY}px))`;
    }

    // Swiping DOWN
    else {
        currentPage.style.transform =
            `translateY(${currentY}px)`;

        incomingPage.style.transform =
            `translateY(calc(-100% + ${currentY}px))`;
    }
});

reader.addEventListener("pointerup", (event) => {

    if (!dragging) {
        return;
    }
    dragging = false;
    const threshold = reader.clientHeight * 0.25;

    // Swipe UP
    if (currentY < -threshold) {

        currentPage.style.transition =
            "transform 0.25s ease";

        incomingPage.style.transition =
            "transform 0.25s ease";

        currentPage.style.transform =
            "translateY(-100%)";

        incomingPage.style.transform =
            "translateY(0)";

        nextParagraph(book, 1);

    }

    // Swipe DOWN
    else if (currentY > threshold) {

        currentPage.style.transition =
            "transform 0.25s ease";

        incomingPage.style.transition =
            "transform 0.25s ease";

        currentPage.style.transform =
            "translateY(100%)";

        incomingPage.style.transform =
            "translateY(0)";
        
        nextParagraph(book, -1);

    }

    // Didn't swipe far enough
    else {

        currentPage.style.transition =
            "transform 0.2s ease";

        incomingPage.style.transition =
            "transform 0.2s ease";

        currentPage.style.transform =
            "translateY(0)";

        incomingPage.style.transform =
            "translateY(100%)";

        if (currentY < 0) {
            incomingPage.style.transform =
                "translateY(100%)";
        } else {
            incomingPage.style.transform =
                "translateY(-100%)";
        }
    }
});
//END Swipe config
/*
function changeWord(textScroller) {
    if (textScroller.text.length == textScroller.wordIndex) {
        stopInterval(textScroller);
        return
    }
    var splitted = splitWord(textScroller.text[textScroller.wordIndex])
    prefixElement.innerHTML = splitted[0];
    fixElement.innerHTML = splitted[1];
    suffixElement.innerHTML = splitted[2];
    textScroller.wordIndex++;
}

function startInterval(textScroller) {
    textScroller.i = setInterval(() => {
        changeWord(textScroller)
    }, textScroller.speed);
}

function stopInterval(textScroller) {
    if (textScroller.i) {
        clearInterval(textScroller.i);
        textScroller.i = undefined;
    }
}

function toggleInterval(textScroller) {
    if (textScroller.i) {
        stopInterval(textScroller);
    }
    else {
        startInterval(textScroller);
    }
}
    */

function changeWord(textScroller) {
    if ((textScroller.text.length == textScroller.wordIndex_Paragraph) || (settings.playState != true)) {
        return
    }
    else {
        var delay = getDelay(textScroller);
        console.log(delay);
        //var words = textScroller.text.split(" ");
        var splitted = splitWord(textScroller.text[textScroller.wordIndex_Paragraph]);
        prefixElement_Next.innerHTML = splitted[0];
        fixElement_Next.innerHTML = splitted[1];
        suffixElement_Next.innerHTML = splitted[2];

        if (settings.surroundingWords > 0) {
            var surrounding = getSurroundingWords(textScroller);
            preWord_Next.innerHTML = surrounding[0];
            sufWord_Next.innerHTML = surrounding[1];
        }
    
        textScroller.wordIndex_Paragraph++;
        timer = setTimeout(() => changeWord(textScroller), delay);
    }

}

function changeParagaph(paragraphScroller) {
    let para = (paragraphScroller.paragraphs[paragraphScroller.paragraphIndex_Chapter]);
    changeWord(para);
    
    //paragraphScroller.paragraphIndex_Chapter++;
}

function changeChapter(chapterScroller) {
    let chap = chapterScroller.chapters;
    if (chap[chapterScroller.chapterIndex_Book].paragraphs.length > chap[chapterScroller.chapterIndex_Book].paragraphIndex_Chapter) {
        chapterScroller.chapterIndex_Book
    }
    changeParagaph(chap[chapterScroller.chapterIndex_Book])
}

function getDelay(textScroller) {
    var delay = 60000/settings.wpm;

    if (/[.!?]["']?$/.test(textScroller.text[textScroller.wordIndex_Paragraph])) {
        return delay + 250;
    }

    if (/[,;:—]["']?$/.test(textScroller.text[textScroller.wordIndex_Paragraph])) {
        return delay + 100;
    }
    return delay
}

function changeSpeed(amt) {
    settings.wpm = settings.wpm + amt;
    wpmDisplay.innerHTML = settings.wpm;

    //changeInterval();

}

function splitWord(word) {
    const cleanWord = word.replace(/[^\p{L}\p{N}]/gu, ""); //Removes punctuation from the word count for proper centering
    var l = cleanWord.length
    var mid = Math.ceil(l/2)-1;
    var fix = word[mid];
    var prefix = word.slice(0,mid);
    var suffix = word.slice(mid+1,word.length);
    var splitted = [prefix, fix, suffix];
    return splitted
}

function getSurroundingWords(textScroller) {
    const currentWord = textScroller.wordIndex_Paragraph;
    var prewords = "";
    var sufwords = "";
    for (let i = 1; i <= settings.surroundingWords; i++ ) {
        textScroller.text[currentWord - i] ? prewords = (textScroller.text[currentWord - i] + " " + prewords): prewords="";
        textScroller.text[currentWord + i] ? sufwords+=(textScroller.text[currentWord + i] + " "): sufwords="";
    }
    var surrounding = [prewords, sufwords];
    return surrounding
}

function nextParagraph(textScroller, direction) {

    clearTimeout(timer);

    prefixElement_Next = incomingPage.getElementsByClassName('prefix')[0].getElementsByClassName('letter')[0];
    fixElement_Next = incomingPage.getElementsByClassName('fix')[0].getElementsByClassName('letter')[0];
    suffixElement_Next = incomingPage.getElementsByClassName('suffix')[0].getElementsByClassName('letter')[0];

    preWord_Next = incomingPage.getElementsByClassName('prefix')[0].getElementsByClassName('otherWords')[0];
    sufWord_Next = incomingPage.getElementsByClassName('suffix')[0].getElementsByClassName('otherWords')[0];

    //prefixElement = currentPage.getElementsByClassName('prefix')[0];
    //fixElement = currentPage.getElementsByClassName('fix')[0];
    //suffixElement = currentPage.getElementsByClassName('suffix')[0];

    // Stop current RSVP
    //clearTimeout(...);
    let temp = currentPage;
    currentPage = incomingPage;
    incomingPage = temp;

    
    //textScroller.paragraphIndex_Chapter++;
    initializeParagraph(textScroller, direction);
    settings.playState = true;

    setTimeout(() => changeChapter(textScroller), 500);

    // Move paragraph index
    //t

    // Load next paragraph
    // Start RSVP again
}

function initializeParagraph(textScroller, direction) {
    
    textScroller.chapters[0].paragraphIndex_Chapter += direction;
    var currentChapter = textScroller.chapters[0];
    var nextParagraph = currentChapter.paragraphs[(currentChapter.paragraphIndex_Chapter)];


    //var currentSplitted = splitWord(currentParagraph.text[currentParagraph.wordIndex_Paragraph]);
    //prefixElement.innerHTML = currentSplitted[0];
    //fixElement.innerHTML = currentSplitted[1];
    //suffixElement.innerHTML = currentSplitted[2];

    var nextSplitted = splitWord(nextParagraph.text[nextParagraph.wordIndex_Paragraph]);
    prefixElement_Next.innerHTML = nextSplitted[0];
    fixElement_Next.innerHTML = nextSplitted[1];
    suffixElement_Next.innerHTML = nextSplitted[2];

}

async function loadData() {

    const response = await fetch(`${BASE_URL}/books/book.json`);
    book = await response.json();
}

function startInterval() {
    settings.playState = true;
    changeChapter(book);
}

function stopInterval() {
    clearTimeout(timer);
    settings.playState = false;
}

function toggleInterval() {
    if (settings.playState) {
        stopInterval();
    }
    else {
        startInterval();
    }
}

function changeInterval() {
    if (settings.playState) {
        stopInterval();
        startInterval();
    }
}

async function start() {
    await loadData();
    initializeParagraph(book, -1); //NEED TO CHANGE THIS.
}

start();