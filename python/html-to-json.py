from bs4 import BeautifulSoup
import json
from bs4 import XMLParsedAsHTMLWarning
import warnings
import re

#cd ../python
#python html-to-json.py

warnings.filterwarnings("ignore", category=XMLParsedAsHTMLWarning)

#book = {
#    "wordIndex": 0,
#    "speed": 100,
#    "wpm": 400,
#    "chapterIndex_Book": 0,
#    "playState": False,
#    "chapters": [
#        {
#            "paragraphIndex_Chapter": 0,
#            "paragraphs": [
#
#            ]
#        }
#    ]
#}

book = {
    "wordIndex": 0,
    "speed": 100,
    "wpm": 400,
    "chapterIndex_Book": 0,
    "playState": False,
    "chapters": [
    ]
}


def parseChapter(chapterFile):

    with open(chapterFile, "r", encoding="utf-8") as f:
        soup = BeautifulSoup(f, "lxml")
        f.close()

    ##for index, paragraph in enumerate(soup.find_all("p")):
    ##    book["chapters"][0]["paragraphs"].append({
    ##        "id": index,
    ##        "wordIndex_Paragraph": 0,
    ##        "wpm": 500,
    ##        "tempo": 1.0,
    ##        "text": re.split(r'\s+|(?<=\u2060—)', paragraph.get_text(" ", strip=True)) #Splits at - , and spaces
    ##    })

    chapterContent = []

    for index, paragraph in enumerate(soup.find_all("p")):
        
        chapterContent.append({
            "id": index,
            "wordIndex_Paragraph": 0,
            "tempo": 1.0,
            "text": re.split(r'\s+|(?<=\u2060—)', paragraph.get_text(" ", strip=True)) #Splits at - , and spaces
        })
    return chapterContent

    

#parseChapter("chapter1.xhtml")

def extractSections(book_repo, book_json):

    path = book_repo + "/src/epub/content.opf"

    with open(path, "r", encoding="utf-8") as f:
        soup = BeautifulSoup(f, "lxml")
        sections = [
            itemref.get("idref")
            for itemref in soup.package.spine.find_all("itemref")
        ]
        f.close()

    book_json["sections"] = sections

def iterateSections(book_repo, book_json):

    path = book_repo + "/src/epub/text/"

    for index, s in enumerate(book_json["sections"]):
        chapterContent = parseChapter(path + s)
        book_json["chapters"].append({
            "id": index,
            "paragraphIndex_Chapter": 0,
            "paragraphs": chapterContent
        })
        
        

    
extractSections("herman-melville_moby-dick-master", book)
iterateSections("herman-melville_moby-dick-master", book)

with open("../jekyll/books/book.json", "w", encoding="utf-8") as f:
        json.dump(book, f, ensure_ascii=False, indent=2)