'use client';

import React from 'react';
import AdSpace from '@/components/AdSpace';

interface ContentRendererProps {
    content: string;
}

const ContentRenderer: React.FC<ContentRendererProps> = ({ content }) => {
    if (!content || typeof content !== 'string') return null;

    // Simple splitter: split by closing paragraph tag
    // Note: This is a naive approach. For production, use a proper HTML parser (like html-react-parser).
    // This assumes the content from FBR-Blogger is relatively clean HTML.
    // Improved splitter: detect if we have HTML tags or plain text
    const hasTags = content.includes('<p>') || content.includes('<div');
    const sections = hasTags ? content.split('</p>') : content.split('\n\n');

    return (
        <div className="prose dark:prose-invert prose-lg max-w-none dark:text-slate-300 text-slate-800 leading-relaxed mb-16">
            {(() => {
                let wordCountSinceLastAd = 0;

                return sections.map((chunk, index) => {
                    const trimmed = chunk.trim();
                    if (!trimmed) return null; // Skip empty chunks

                    const isLast = index === sections.length - 1;

                    // Approximate word count by stripping HTML tags
                    const plainText = trimmed.replace(/<[^>]*>?/gm, '');
                    const wordsInChunk = plainText.split(/\s+/).filter(w => w.length > 0).length;

                    wordCountSinceLastAd += wordsInChunk;

                    // Inject Ad after approximately 300 words, but not at the very end
                    let shouldInjectAd = false;
                    if (wordCountSinceLastAd >= 300 && !isLast) {
                        shouldInjectAd = true;
                        wordCountSinceLastAd = 0; // Reset counter after ad injection
                    }

                    // Re-wrap in P if it was plain text or split
                    const htmlContent = hasTags ? (trimmed.endsWith('</p>') ? trimmed : (trimmed + '</p>')) : `<p>${trimmed.replace(/\n/g, '<br/>')}</p>`;

                    return (
                        <React.Fragment key={index}>
                            <div dangerouslySetInnerHTML={{ __html: htmlContent }} />
                            {shouldInjectAd && (
                                <AdSpace position="column" className="my-8 mx-auto" />
                            )}
                        </React.Fragment>
                    );
                });
            })()}
        </div>
    );
};

export default ContentRenderer;
