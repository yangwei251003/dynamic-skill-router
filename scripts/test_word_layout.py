"""Regression tests for the desktop helper's package preflight and physical-page lookup."""
import io
import unittest
import zipfile

from word_layout import Unsupported, matching_pages, validate_package


def package(changes=None):
    parts = {
        "[Content_Types].xml": (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-'
            'officedocument.wordprocessingml.document.main+xml"/></Types>'),
        "_rels/.rels": (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="word/document.xml" Type="http://schemas.openxmlformats.org/'
            'officeDocument/2006/relationships/officeDocument"/></Relationships>'),
        "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
    }
    parts.update(changes or {})
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as archive:
        for name, value in parts.items():
            archive.writestr(name, value)
    return result.getvalue()


class LayoutTests(unittest.TestCase):
    def test_basic_package(self):
        validate_package(package())

    def test_reject_unsupported_before_word_opens(self):
        for extra in (
                {"word/_rels/document.xml.rels": '<Relationships><Relationship TargetMode="External" Target="https://example.invalid" Type="image"/></Relationships>'},
                {"word/vbaProject.bin": "stub"},
                {"word/settings.xml": "<!DOCTYPE settings><settings/>"},
                {"word/document.xml": "<document><fldSimple/></document>"},
                {"word/settings.xml": '<?xml-stylesheet href="file.xml"?><settings/>'},
        ):
            with self.subTest(part=list(extra)), self.assertRaises(Unsupported):
                validate_package(package(extra))

    def test_literal_matches_use_physical_pages(self):
        self.assertEqual(matching_pages(["😀A^", "😀A^"], "😀A^"), [1, 2])
        self.assertEqual(matching_pages(["before12", "34after"], "1234"), [1, 2])
        self.assertEqual(matching_pages(["first", "", "last"], "last"), [3])
        self.assertEqual(matching_pages(["UPPER"], "upper"), [])


if __name__ == "__main__":
    unittest.main()
