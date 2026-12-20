---
title: Java Learning Notes
tags: [Programming]
date: 2017-08-19 00:00:00
---

> Java evangelism: Java is awesome.

# Basic Concepts of Computer Software

## The Concept of Software

As everyone knows, a computer is divided into hardware and software. Anything you can see and touch counts as hardware, such as hard drives and motherboards, while what you cannot touch counts as software.<br>
In more technical terms, software is a sequence of instructions. How should we understand this? Take a simple example: when you enroll at a school, the school gives you a checklist that usually specifies where to pay fees first, then where to pick up your ID, take a physical exam, and so on—at least a dozen steps. If you view each action as an instruction, that is the essence of software.<br>
Or, following the von Neumann computer architecture, a computer accepts input, processes it, and returns output. Software works the same way: it provides an interface to accept user input, processes it according to logic, and feeds the results back to the user. This applies to both ordinary applications and games.

## Why Are Computers Binary?

As is well known, modern computers store and process data in binary. Why binary instead of the more familiar decimal system?<br>
The reason is simple: modern computers are electronic computers with only two internal states, so a new numeral system—binary—was adopted based on these two states. This greatly simplifies the structure of electronic computers, allowing mathematical binary to be implemented using states such as the presence or absence of electric current, light, or magnetism. Mathematically, 0 and 1 are simply used to represent these two states.<br>
Of course, as science advances, if future computers are no longer electronic computers, binary may eventually disappear as well.

## Computer Storage Units

Since computers are electronic, the smallest unit of storage is one binary digit, called a bit in English and abbreviated as `b`. A single bit has only 2 values: 0 or 1.<br>
Because a bit is too small as a unit, another concept was designed—the byte, abbreviated as `B`. By definition, 1 byte is 8 bits, i.e., 1B = 8b. When people refer to 8-bit machines or 16-bit machines, they are referring to the smallest unit of data a CPU processes at one time.<br>
Larger units follow in sequence as KB, MB, GB, and TB, each scaling by 2<sup>10</sup>, or 1024—meaning 1KB = 1024B, 1MB = 1024KB, and so on.<br>
Here is a quick practical note: when you buy a hard drive, say 160GB, manufacturers use a base of 1000 rather than 1024. So after formatting, a 160GB drive only has about:
(160 X 1000 X1000 X1000) / 1024/1024/1024 = 149GB

> Source: http://blog.csdn.net/Mailbomb/archive/2008/04/07/2257453.aspx

# The Concept of Number Bases

Because it is impossible to invent a unique symbol for every single numeric value, composite numbers must be formed by combining basic digits—this gives rise to the concept of number bases (radices).<br>
In fact, all number bases are human inventions created to make counting convenient. Today, the most commonly used base is decimal, though other bases are also in use. For example, the Chinese idiom "half a catty, eight taels" (meaning two things are equivalent) reflects the ancient convention where one catty equaled sixteen taels, which is a base-16 (hexadecimal) counting system.<br>
Common bases in computer programming include binary, octal, decimal, and hexadecimal, with decimal remaining the primary representation. In programming, numeric literals written directly are decimal by default.<br>
For any number base, there are two fundamental concepts: the radix (base digits) and the arithmetic rules.<br>

## Base Digits (Radix)

The base digits are the fundamental digits that make up a number system—digits that cannot be broken down further. For example, decimal uses 0–9, binary uses 0 and 1, octal uses 0–7, and hexadecimal uses 0–9 and A–F (case-insensitive). An easy way to remember this is that for base `n`, the digits are `[0, n-1]`, and the number of digits equals the base value (decimal has ten digits, and so forth).

## Arithmetic Rules

Arithmetic rules are the rules for carrying and borrowing, which correspond to the concept of positional weight in computer science textbooks. For decimal, the rule is "carry 1 when reaching 10, borrow 1 as 10"—meaning when a lower position reaches 10, it carries 1 to the higher position, and 1 borrowed from a higher position equals 10 in the lower position. Other bases work the same way: for binary, it is "carry 1 when reaching 2, borrow 1 as 2," and the same applies to octal and hexadecimal.<br>
In mathematics, to indicate the base of a number, the following notation is often used: `[value]base`, for example `[10]2` represents the binary value `10`.

## Binary

Binary is the internal representation of data inside a computer, so anyone learning computer programming must be familiar with it. Knowing binary serves several purposes:

### Easier Understanding of Computer Data Storage

Many internal conversions in a computer, such as explicit type casting between data types, can be explained through binary to understand the final resulting value.

### High Arithmetic Speed in Binary

Binary arithmetic is much faster than decimal arithmetic. For example, computing 2<sup>n</sup> via bit shifting is far more efficient than standard mathematical multiplication.

### Using Binary Values for Data Storage

Storing values in binary saves resources by using individual bits to store flags and information; for example, common hardware control signals are provided in binary form.
As mentioned earlier, binary contains two digits, 0 and 1, and follows the rule "carry 1 when reaching 2, borrow 1 as 2." Below is a brief overview of counting in binary.<br>
For instance, decimal 0–9 expressed in binary are:<br>
0, 1, 10, 11, 100, 101, 110, 111, 1000, 1001<br>
Note: Values are separated by commas.<br>

# Data Representation Inside a Computer

The overarching principle of internal data representation in a computer is: digitize and numericalize everything. This is also the fundamental approach to handling data in programming—the deeper your understanding of programming, the more you will appreciate this principle.
In fact, computers have no other choice: because they can only store two digits, 0 and 1, all kinds of content—instructions, data, images, text, and more—must be digitized into 0s and 1s for storage, transmission, and display.

# Integer Representation

Integers can be positive or negative, yet a computer can only store 0 and 1. Therefore, the computer digitizes the sign by using the most significant bit of a binary code as the sign bit, defining 0 as positive and 1 as negative. This is the convention for digitizing signs.<br>
As mentioned earlier, integers are stored inside a computer in binary form. However, to simplify arithmetic and reduce CPU hardware complexity, two's complement representation is used for both storage and computation.
The directly converted binary forms introduced earlier are called the sign-magnitude (original) representation of an integer. For positive integers, the sign-magnitude, one's complement, and two's complement representations are all identical to the number itself.<br>
For negative integers, let us examine their structure closely. Take an 8-bit machine as an example, where a number occupies 8 bits (1 byte): the highest bit stores the sign, and the remaining bits store the magnitude. For example, the sign-magnitude representation of -8 is `10001000`, where the leading `1` indicates negative and the remaining 7 bits represent the magnitude.<br>
The one's complement of a negative number keeps the sign bit unchanged and inverts all other bits (0 becomes 1, 1 becomes 0), so the one's complement of -8 is `11110111`.<br>
The two's complement of a negative number adds 1 to the magnitude bits of the one's complement, operating only on the magnitude bits without altering the sign bit. Thus, the two's complement of -8 is `11111000`, with a carry propagating from the lower bits to the higher bits.<br>
Rule: The two's complement of a two's complement equals the original sign-magnitude representation of the negative number.<br>
That is, taking the two's complement of a negative number's two's complement recovers its sign-magnitude form.<br>
Understanding integer representation is very helpful for grasping data ranges and the values produced after type casting, and it is also the foundation for bitwise operations.<br>
Note: Fractional numbers, called floating-point numbers in programming languages, are stored differently from integers.<br>

# Character Representation

A character refers to a single symbol inside a computer, such as punctuation marks, English letters, or Chinese characters. Because there are many different kinds of characters that a computer cannot represent directly, programming uses a standard approach: assigning a numeric code to each character—for instance, defining `a` as 97, `b` as 98, and so on.<br>
Because there are many characters requiring codes, standardized mapping tables between characters and numbers were defined. These mapping tables are called character sets, with common examples including ASCII, GB2312, and BIG5.<br>
Inside the computer, storage, arithmetic, and transmission only need to use these numeric codes.<br>
Character sets provide an effective solution for storing and transmitting characters.<br>
Consequently, characters can participate in arithmetic operations inside a program—what actually participates in the calculation is the character's numeric code. The patterns in character sets form the basis for many character transformation algorithms.<br>

# Introduction to Java

Java is currently one of the mainstream development languages in the programming world. Here is a brief introduction to some background knowledge related to Java.

## History of the Java Language

In 1991, Sun Microsystems in the United States established the Green Team led by James Gosling to conduct cutting-edge software research for consumer electronics (now known as smart appliances). Initially, the team chose the already mature C++ language for design and development, but discovered that running C++ programs required substantial device memory, which would increase hardware costs and hurt market competitiveness. Therefore, building upon C++, the team created a new language. Because the team leader was fond of an oak tree outside his office window, he named the language Oak—the predecessor of Java.<br>
However, the research team's work did not turn into a Sun product or generate revenue for the company. Like many corporate research projects, Oak faced the risk of being canceled.<br>
Yet when one door closes, another opens: because Oak was specifically designed for memory-constrained consumer electronics, both its runtime environment and program footprint were very small. Consequently, during the rise of the Internet in 1994, it found its true calling. To demonstrate Java's powerful development capabilities, Sun even built a dedicated web browser written in Java—HotJava.<br>
With the growth of the Internet and the integration of Oak with web browsers, a technology called Applet emerged (though it has since been eclipsed by Flash). Applets allowed small programs to be embedded and executed within web pages, helping transition the Internet from static pages to dynamic ones and giving Sun's research team a new lease on life.<br>
In March 1995, Sun officially released the Java language to the public, marking the official birth of Java.
Java milestones:<br>
March 1995: Sun released Java; the Java language was born.<br>
January 1996: JDK 1.0 was released.<br>
February 1997: JDK 1.1 was released.<br>
December 1998: JDK 1.2 was released, a milestone for Java, when Java was first divided into three platforms: J2SE, J2EE, and J2ME. Soon after, Sun renamed Java to Java 2, and domestic developers began learning and adopting it.<br>
May 2000: JDK 1.3 was released.<br>
February 2002: JDK 1.4 was released.<br>
October 2004: JDK 1.5 was released, and Sun renamed it J2SE 5.0.<br>
June 2006: JDK 1.6 was released, also known as Java SE 6.0. At the same time, the "2" was dropped from each edition: J2EE became Java EE, J2SE became Java SE, and J2ME became Java ME.

## Java Program Development Process

As is well known, programming languages are divided into interpreted and compiled languages. An interpreted language means the runtime environment reads and executes source code line by line, much like an interpreter at a press conference translating each sentence as the speaker says it. A compiled language, on the other hand, translates source code all at once into a file of machine instructions that the operating system can execute directly, such as an `.exe` file on Windows, after which only the compiled file needs to be run.<br>
Java is a special language that uses a "compile first, then interpret" execution model. That is, Java source code is first compiled into intermediate bytecode `.class` files, and then interpreted and executed at runtime based on the contents of those `.class` files. Strictly speaking, Java is a hybrid compiled-and-interpreted language.<br>
The general steps for developing a Java program are as follows:<br>

1. Write the source code.<br>
2. Compile the source code; if there are syntax errors, return to step 1.<br>
3. Run the compiled `.class` file; if there are logic (functional) errors, return to step 1.<br>
4. Package the deployment files.<br>

# Setting Up the Development Environment

> "A craftsman must sharpen his tools to do good work."<br>
> To develop programs, you must first install the relevant development software and become familiar with its basic usage. This chapter introduces two categories of development tools:<br>

## Basic Development Tools

Basic development tools form the foundation of programming, providing essential capabilities such as compiling and running programs, and serve as the basis for other tools.<br>
The basic development tool for Java is the JDK, provided free of charge by Sun.<br>
In real-world development, for convenience and productivity, developers rarely use basic development tools directly on their own, so you only need to master their basic usage.

## Integrated Development Environments (IDEs)

An Integrated Development Environment (IDE) combines a wide range of programming features—such as code editing, debugging, and deployment—into a single application to facilitate development, boost productivity, and simplify many programming workflows.<br>
There are many IDEs for Java, with common ones including IntelliJ IDEA, IntelliJ IDEA, IntelliJ IDEA, and so on.<br>
Because IDEs are used almost exclusively in practical development, it is essential to become proficient with them during your studies.<br>
Most IDEs work similarly, so once you master one, learning others is straightforward.<br>

## The JDK Development Environment

JDK (Java Developer's Kit), also known as J2SDK (Java 2 Software Development Kit), is the foundational Java development kit provided by Sun. It includes the Java compiler, runtime tools, and the execution environment (JRE).<br>
The JDK is now an open-source, free tool.<br>
The JDK is the foundation for all other Java development tools—meaning you must install the JDK before installing any other Java IDE or tool.<br>
For beginners, learning with the JDK lets you focus on Java syntax early on and gain a deeper understanding of underlying mechanics, which is very beneficial for future development.<br>
However, the JDK does not include a source code editor—a common trait of many basic tools provided by Sun—so actual code must be written in a separate text editor. In fact, source code in most programming languages is simply plain text saved with a specific file extension.<br>
Many text editors work well for Java, such as JCreator, EditPlus, and UltraEdit.<br>

### Obtaining the JDK

If you need the latest version of the JDK, you can download it from the official website.

# The First FuckWorld Program

Most beginners learning a new language start with the same standard HelloWorld, so I am writing something different.<br>
Below is a Java `FuckWorld` program:

```java
public class FuckWorld
{
　public static void main(String[] args)
  {
　　System.out.println("Fuck The world!");
　}
}
```

When writing the code, pay attention to the following points:

- Letters in the source code are case-sensitive.

- All punctuation marks must be half-width characters (standard English input punctuation).

- Indentation is only for readability; during compilation, all leading and trailing spaces on each line are ignored.

### How to Save the Code

Java source files must have the `.java` extension. Although the filesystem may be case-insensitive, it is conventionally written in lowercase.

Regarding the source file name, if the class in the source code is declared with `public`, as shown below:

```java
public class FuckWorld
```

then the file name must match the identifier following `class`, meaning it must be `FuckWorld`, and this name is case-sensitive. Therefore, the full file name must be `FuckWorld.java`.

If the source code declaration does not use `public`, as shown below:

```java
class FuckWorld
```

then there is no strict requirement on the file name, though the extension must still be `.java`.

Usually, a source file contains only one class declaration, and that declaration is marked `public`.<br>
When saving the file, there is no specific restriction on the directory path—it can be saved anywhere. For clarity in the following explanation, we save this code in the `d:\java\chapter2` folder and use this path consistently below.<br>
Once saved, the file will appear in that directory. The displayed icon depends on the software installed on your computer, but this does not affect usage.<br>
The steps to save the code in Notepad are as follows:<br> 1. Select `File` > `Save` in Notepad.<br> 2. Navigate to `d:\java\chapter2`.<br> 3. Set "Save as type" to `All Files`.<br> 4. Enter the file name `FuckWorld.java`.<br> 5. Click the `Save` button.<br> ### How to Compile the Code<br>
Once the source file is saved, you can compile the program using the compiler included in the JDK.<br>
As mentioned earlier, compilation translates source code into an executable format for that language. In Java, the executable files have the `.class` extension and are called class files or bytecode files.<br>
Compilation is performed using `javac.exe` located in the `bin` directory of the JDK.<br>
The steps to compile a program from the command line are as follows:<br>

- Open the Command Prompt window.<br>
  Select `Start` > `Programs` > `Accessories` > `Command Prompt`.<br>
  Alternatively, select `Start` > `Run`, type `cmd` in the input box, and open the window.<br>
- Switch to the directory where the source code is saved.<br>
  Type `d:` in the command line and press Enter to switch to drive D.<br>
  Then type `cd java\chapter2` to switch to the source code directory.<br>
  The prompt in Command Prompt will now display: `D:\java\chapter2>`.<br>
- Enter the compilation command.<br>
  The command syntax is: `javac <full source file name>`<br>
  For example: `javac FuckWorld.java`<br>
  Press Enter to execute the command. If there is no output, compilation succeeded and `FuckWorld.class` is generated in the source directory. If error messages appear, there is a syntax error—carefully check your code, file name, and directory path.<br>
  Note: The full source file name is case-sensitive.<br>
  After successful compilation, you obtain the compiled `FuckWorld.class` file corresponding to `HelloWorld.java`.<br>
  Note: To view the command-line options for `javac`, type `javac` directly in the Command Prompt window and press Enter.<br>
